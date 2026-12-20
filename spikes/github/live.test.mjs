import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { serve, readSettings } from './live.mjs'

test('the loopback receiver preserves signed bytes and returns no PR or token data', async t => {
  const bytes = Buffer.from(' { "title": "ทดสอบ" }\n')
  let calls = 0
  const server = serve(async req => {
    calls++
    assert.deepEqual(Buffer.from(await req.arrayBuffer()), bytes)
    assert.equal(req.headers.get('x-github-delivery'), 'test')
    return { status: 200, matched: true, issue: 3, pr: 7 }
  }, 0, () => {})
  t.after(() => server.close())
  await once(server, 'listening')
  const { address, port } = server.address()
  assert.equal(address, '127.0.0.1')
  const url = 'http://' + address + ':' + port + '/github'
  const init = { method: 'POST', headers: { 'x-github-delivery': 'test' }, body: bytes }
  assert.equal((await fetch(url + '/other', init)).status, 404)
  assert.equal((await fetch(url)).status, 405)
  const response = await fetch(url, init)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '')
  assert.equal(calls, 1)
})

test('incomplete settings and ambiguous repository paths cannot start the receiver', () => {
  assert.throws(() => readSettings({}), /GITHUB_APP_ID/)
  const config = {
    GITHUB_APP_ID: '123', GITHUB_INSTALLATION_ID: '91', GITHUB_REPOSITORY_ID: '42',
    GITHUB_SANDBOX_REPO: 'example/../other', GITHUB_PR_NUMBER: '7', GITHUB_ISSUE_NUMBER: '3',
  }
  assert.throws(() => readSettings(config), /GITHUB_SANDBOX_REPO/)
})
