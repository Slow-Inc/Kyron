import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, verify } from 'node:crypto'
import { createProbe } from './installation.mjs'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const config = {
  appId: 123, privateKey, secret: 'local-fixture', installationId: 91, repositoryId: 42,
  repository: 'example/sandbox', issue: 3, pr: 7,
}
const pr = { number: 7, title: 'ทดสอบ', state: 'open', base: { repo: { id: 42 } } }

function event(repositoryId = 42, id = 'delivery-a') {
  const body = JSON.stringify({ installation: { id: 91 }, repository: { id: repositoryId }, pull_request: pr })
  return new Request('http://localhost/github', { method: 'POST', body, headers: {
    'x-github-event': 'pull_request', 'x-github-delivery': id,
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', config.secret).update(body).digest('hex'),
  } })
}

function fixture(overrides = {}, settings = config) {
  const calls = []
  const probe = createProbe(settings, async (url, init) => {
    const path = new URL(url).pathname
    calls.push({ path, ...init })
    if (path in overrides) return overrides[path]()
    switch (path) {
      case '/app/installations/91/access_tokens': return Response.json({ token: 'fixture-token' }, { status: 201 })
      case '/repos/example/sandbox/pulls/7': return Response.json(pr)
      case '/repos/example/sandbox/issues/3': return Response.json({ number: 3, state: 'open' })
      case '/installation/token': return new Response(null, { status: 204 })
      default: throw new Error('Unexpected URL')
    }
  })
  return { calls, probe }
}

test('a signed PR is reconciled with an issue using a single-repo read grant that gets revoked', async () => {
  const { probe, calls } = fixture()
  const result = await probe(event())
  assert.deepEqual(result, { status: 200, matched: true, pr: 7, issue: 3 })
  const [auth] = calls
  assert.equal(auth.method, 'POST')
  assert.deepEqual(JSON.parse(auth.body), {
    repository_ids: [42], permissions: { pull_requests: 'read', issues: 'read' },
  })
  const [header, payload, sig] = auth.headers.Authorization.slice(7).split('.')
  assert.ok(verify('RSA-SHA256', Buffer.from(header + '.' + payload), publicKey, Buffer.from(sig, 'base64url')))
  assert.equal(calls.at(-1).method, 'DELETE')
  assert.equal(calls.at(-1).path, '/installation/token')
})

test('a PR returned by the issues endpoint cannot stand in for a separate issue', async () => {
  const { probe } = fixture({
    '/repos/example/sandbox/issues/3': () => Response.json({ number: 3, pull_request: {} }),
  })
  assert.equal((await probe(event())).matched, false)
})

test('a foreign repo or bad signature triggers no GitHub requests', async () => {
  const { probe, calls } = fixture()
  assert.deepEqual(await probe(event(43)), { status: 403 })
  const bad = event()
  bad.headers.delete('x-hub-signature-256')
  assert.deepEqual(await probe(bad), { status: 401 })
  assert.equal(calls.length, 0)
})

test('an optional known control repo must be outside the app installation', async () => {
  const probe = createProbe({ ...config, control: 'example/control' }, async (url, init) => {
    assert.equal(url, 'https://api.github.com/repos/example/control/installation')
    assert.equal(init.method, 'GET')
    return Response.json({ id: 91 })
  })
  await assert.rejects(probe(event()), /Control repository/)
})

test('only a 404 counts as a missing installation, never a failed authentication', async () => {
  for (const status of [401, 404]) {
    const { probe } = fixture({
      '/repos/example/control/installation': () => new Response(null, { status }),
    }, { ...config, control: 'example/control' })
    if (status === 401) await assert.rejects(probe(event()), /HTTP 401/)
    else assert.equal((await probe(event())).controlStatus, 404)
  }
})

test('only one grant is issued for concurrent or repeated deliveries with the same ID', async () => {
  const { probe, calls } = fixture()
  const results = await Promise.all([probe(event()), probe(event())])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 204])
  assert.equal((await probe(event())).status, 204)
  assert.equal(calls.filter(c => c.method === 'POST').length, 1)
})

test('a failed read revokes the token, withholds response details and allows retry', async () => {
  let attempt = 0
  const { probe, calls } = fixture({
    '/repos/example/sandbox/pulls/7': () => ++attempt === 1
      ? new Response('sensitive response', { status: 503 }) : Response.json(pr),
  })
  await assert.rejects(probe(event()), { message: 'GitHub HTTP 503' })
  assert.equal(calls.at(-1).method, 'DELETE')
  assert.equal((await probe(event())).matched, true)
})

test('a signed setup ping is acknowledged without issuing a grant', async () => {
  const { probe, calls } = fixture()
  const body = JSON.stringify({ zen: 'fixture' })
  const ping = new Request('http://localhost/github', { method: 'POST', body, headers: {
    'x-github-event': 'ping',
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', config.secret).update(body).digest('hex'),
  } })
  assert.deepEqual(await probe(ping), { status: 204 })
  assert.equal(calls.length, 0)
})
