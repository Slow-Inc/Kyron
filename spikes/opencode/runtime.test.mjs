import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { runPrompt } from './runtime.mjs'
import { startFixture } from './fixture.mjs'

test('rejects an already cancelled run before creating a session', async () => {
  await assert.rejects(runPrompt(null, 'cancel', AbortSignal.abort()), { name: 'AbortError' })
})

test('fixture tool-call SSE frame terminates with real newlines', { timeout: 60000 }, async t => {
  const { modelUrl } = await startFixture(t, { calls: [{ name: 'test_tool', args: { id: 'p1' } }] })
  const res = await fetch(modelUrl + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.ok(text.endsWith('data: [DONE]\n\n'))
  assert.ok(!text.includes('data: [DONE]\\n\\n'))
})

test('OpenCode server and SDK', { timeout: 60000 }, async t => {
  const { client, requests, registryRequests, stream, baseUrl, home } = await startFixture(t)
  const { data } = await client.global.health()
  assert.equal(data.version, '1.18.15')
  await t.test('denies unauthenticated session access', async () => {
    assert.equal((await fetch(baseUrl + '/session')).status, 401)
  })
  await t.test('isolates concurrent history and removes completed sessions', async () => {
    const markers = ['marker-a-794', 'marker-b-208']
    const replies = await Promise.all(markers.map(text => runPrompt(client, text, AbortSignal.timeout(15000))))
    assert.deepEqual(replies, ['fixture reply', 'fixture reply'])
    for (const marker of markers) assert.ok(requests.some(body => body.includes(marker)))
    assert.ok(!requests.some(body => markers.every(marker => body.includes(marker))))
    assert.deepEqual((await client.session.list()).data, [])
  })
  await t.test('downloads no packages', async () => {
    // OpenCode logs this once its background install has ended, with or without a network.
    const log = join(home, 'data', 'opencode', 'log', 'opencode.log')
    const installEnded = async () =>
      (await readFile(log, 'utf8').catch(() => '')).includes('background dependency install failed')
    for (const end = Date.now() + 15000; !(await installEnded());) {
      assert.ok(Date.now() < end, 'OpenCode did not log the end of its install')
      await sleep(100)
    }
    assert.deepEqual(registryRequests, [])
  })
  await t.test('rejects provider errors', async () => {
    await assert.rejects(runPrompt(client, 'test-bad-model'), /APIError/)
    assert.deepEqual((await client.session.list()).data, [])
  })
  for (const name of ['AbortError', 'TimeoutError']) {
    await t.test(name + ' stops the active provider stream', { timeout: 8000 }, async () => {
      const controller = new AbortController()
      const signal = name === 'TimeoutError' ? AbortSignal.timeout(1500) : controller.signal
      const stopped = once(stream, 'stopped')
      const started = once(stream, 'started')
      const run = runPrompt(client, 'test-hang', signal)
      await Promise.race([started, run])
      if (name === 'AbortError') controller.abort()
      await assert.rejects(run, { name })
      await stopped
      assert.deepEqual((await client.session.list()).data, [])
    })
  }
})
