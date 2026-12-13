import { test } from 'node:test'
import assert from 'node:assert/strict'
import { goConfig, askGo } from './go.mjs'
import { startRuntime } from '../opencode/fixture.mjs'

test('isolated OpenCode exposes only the Go catalog without making an inference request', async t => {
  const config = goConfig('deepseek-v4-flash', 'fixture-invalid-key')
  const { client } = await startRuntime(config, cleanup => t.after(cleanup))
  const { data } = await client.provider.list({})
  assert.deepEqual(data.all.map(provider => provider.id), ['opencode-go'])
  assert.ok(Object.keys(data.all[0].models).length > 0)
})

test('Go is the only provider and every prompt selects it explicitly', async () => {
  assert.throws(() => goConfig('example', ''), /OPENCODE_GO_API_KEY/)
  assert.throws(() => goConfig('other/model', 'fixture'))
  const config = goConfig('example', 'fixture')
  assert.deepEqual(config.enabled_providers, ['opencode-go'])
  assert.equal(config.model, 'opencode-go/example')
  assert.equal(config.small_model, config.model)
  assert.equal(config.permission['*'], 'deny')
  const session = {
    create: async () => ({ data: { id: 'trial' } }),
    prompt: async ({ model }) => {
      assert.deepEqual(model, { providerID: 'opencode-go', modelID: 'example' })
      return { data: { info: {}, parts: [{ type: 'text', text: 'UNKNOWN' }] } }
    },
    delete: async () => {},
  }
  assert.equal(await askGo({ session }, 'example', 'ทดสอบ'), 'UNKNOWN')
})
