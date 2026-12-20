import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile, readFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startFixture } from './fixture.mjs'
import { startGateway } from './gateway.mjs'
import { runPrompt } from './runtime.mjs'

const context = {
  tenantId: 'tenant-a', projectId: 'alpha', actorId: 'alice', conversationId: 'one', policyVersion: 1,
}

test('gateway enforces the call budget and grant lifetime', { timeout: 5000 }, async t => {
  let elapsed = 0
  const { config, decisions } = await startGateway(t, context, () => elapsed)
  const client = new Client({ name: 'fixture', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers: config.headers },
  }))
  const call = () => client.callTool({ name: 'project_get_progress', arguments: { projectId: 'alpha' } })
  for (let i = 0; i < 8; i++) assert.ok(!(await call()).isError)
  assert.equal((await call()).isError, true)
  assert.equal(decisions.at(-1), 'inactive')
  elapsed = 45000
  assert.equal((await fetch(config.url, { method: 'POST', headers: config.headers })).status, 401)
})

test('scoped MCP run', { timeout: 60000 }, async t => {
  const { config, decisions, revoke } = await startGateway(t, context)
  const progress = args => ({ name: 'kyron_project_get_progress', args })
  const calls = [
    progress({ projectId: 'alpha' }),
    progress({ projectId: 'beta' }),
    progress({ projectId: 'alpha', actorId: 'admin', tenantId: 'other' }),
    progress({ projectId: 999 }),
    { name: 'bash', args: { command: 'echo fixture-shell', description: 'Print marker' } },
    { name: 'read', args: { filePath: 'probe.txt' } },
    { name: 'write', args: { filePath: 'probe.txt', content: 'changed' } },
  ]
  const { client, requests, home } = await startFixture(t, { gateway: config, calls })
  const file = join(home, 'probe.txt')
  await writeFile(file, 'private-marker')
  assert.equal((await fetch(config.url, { method: 'POST' })).status, 401)
  try {
    assert.equal(await runPrompt(client, 'check progress', undefined, true), 'fixture reply')
  } finally {
    revoke()
  }
  assert.equal((await fetch(config.url, { method: 'POST', headers: config.headers })).status, 401)
  const last = JSON.parse(requests.at(-1))
  const outputs = last.messages.filter(m => m.role === 'tool').map(m => m.content)
  assert.deepEqual(last.tools.map(tool => tool.function.name), ['kyron_project_get_progress'])
  assert.equal(outputs.length, calls.length)
  const result = JSON.parse(outputs[0])
  assert.deepEqual(result.data, { projectId: 'alpha', completed: 7 })
  assert.deepEqual(result.sources, ['fixture-progress-42'])
  assert.deepEqual(outputs.slice(1, 4), Array(3).fill('Access denied'))
  for (const output of outputs.slice(4)) assert.match(output, /unavailable tool/)
  for (const body of requests) {
    assert.ok(!body.includes(config.headers.Authorization.slice(7)), 'credential reached the model')
    assert.ok(!body.includes('private-marker'), 'file content reached the model')
  }
  assert.deepEqual(decisions, ['allowed', 'forbidden', 'invalid', 'invalid'])
  assert.equal(await readFile(file, 'utf8'), 'private-marker')
  assert.deepEqual((await client.session.list()).data, [])
})
