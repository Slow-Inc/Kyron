import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createSandbox } from './webhook.mjs'

const binding = { installationId: 41, repositoryId: 82, secret: 'fixture-only' }

function delivery({ installation = 41, repository = 82, id = 'event-1', title = 'แก้การซิงก์' } = {}) {
  const body = JSON.stringify({
    action: 'opened', installation: { id: installation }, repository: { id: repository },
    pull_request: { number: 7, title, state: 'open' },
  }, null, 2)
  const headers = {
    'x-github-event': 'pull_request', 'x-github-delivery': id,
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', binding.secret).update(body).digest('hex'),
  }
  return { headers, body }
}

const post = (sandbox, init) => sandbox.receive(new Request('https://fixture.invalid/webhook', { method: 'POST', ...init }))

test('a signed delivery publishes the authorized pull request', async () => {
  const sandbox = createSandbox(binding)
  assert.equal((await post(sandbox, delivery())).status, 200)
  assert.deepEqual(sandbox.snapshot(), [{ number: 7, title: 'แก้การซิงก์', state: 'open' }])
})

test('missing, malformed or mismatched signatures leave the original snapshot unchanged', async () => {
  const sandbox = createSandbox(binding)
  await post(sandbox, delivery())
  const before = sandbox.snapshot()
  for (const change of ['missing', 'short', 'changed']) {
    const event = delivery({ id: change, title: 'different' })
    if (change === 'missing') delete event.headers['x-hub-signature-256']
    if (change === 'short') event.headers['x-hub-signature-256'] = 'sha256=00'
    if (change === 'changed') event.body = event.body.trimEnd() + ' '
    assert.equal((await post(sandbox, event)).status, 401)
    assert.deepEqual(sandbox.snapshot(), before)
  }
})

test('a valid signature cannot grant access to another repository or installation', async () => {
  const sandbox = createSandbox(binding)
  for (const outside of [{ installation: 42 }, { repository: 83 }]) {
    assert.equal((await post(sandbox, delivery(outside))).status, 403)
    assert.deepEqual(sandbox.snapshot(), [])
  }
  assert.equal((await post(sandbox, delivery())).status, 200)
})

test('a missing repository binding or empty secret prevents startup', () => {
  for (const invalid of [{ repositoryId: undefined }, { installationId: 0 }, { secret: '' }]) {
    assert.throws(() => createSandbox({ ...binding, ...invalid }))
  }
})

test('redelivery cannot roll back a newer update to the same pull request', async () => {
  const sandbox = createSandbox(binding)
  await post(sandbox, delivery())
  await post(sandbox, delivery({ id: 'event-2', title: 'newer' }))
  assert.equal((await post(sandbox, delivery())).status, 204)
  assert.equal(sandbox.snapshot()[0].title, 'newer')
})

test('malformed signed events do not consume the delivery ID', async () => {
  const sandbox = createSandbox(binding)
  const missing = delivery()
  delete missing.headers['x-github-delivery']
  const other = delivery()
  other.headers['x-github-event'] = 'issues'
  const malformed = delivery()
  malformed.body = '{'
  malformed.headers['x-hub-signature-256'] = 'sha256=' + createHmac('sha256', binding.secret).update('{').digest('hex')
  for (const event of [missing, other, malformed, delivery({ title: null })]) {
    assert.equal((await post(sandbox, event)).status, 400)
    assert.deepEqual(sandbox.snapshot(), [])
  }
  assert.equal((await post(sandbox, delivery())).status, 200)
})
