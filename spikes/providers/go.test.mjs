import { test } from 'node:test'
import assert from 'node:assert/strict'
import { goConfig, askGo, askGoSafe, goRuntimeOptions, fetchGoModel, formatGoError } from './go.mjs'
import { startRuntime, runtimeEnv } from '../opencode/fixture.mjs'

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

test('live Go runtime enables model catalog fetch while offline default disables it', () => {
  const offline = runtimeEnv('/tmp/test', {}, 'pw')
  assert.equal(offline.OPENCODE_DISABLE_MODELS_FETCH, '1')
  const live = runtimeEnv('/tmp/test', {}, 'pw', goRuntimeOptions)
  assert.equal('OPENCODE_DISABLE_MODELS_FETCH' in live, false)
  assert.equal(live.OPENCODE_DISABLE_AUTOUPDATE, '1')
})

test('fetchGoModel validates against live Go catalog and goConfig registers it', async () => {
  const fakeFetch = async () => ({
    ok: true,
    json: async () => ({ data: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1017', limit: { context: 1000000, output: 384000 } }] }),
  })
  const def = await fetchGoModel('deepseek-v4.1-flash', 'fixture', fakeFetch)
  assert.deepEqual(def, { name: 'DeepSeek V4.1 Flash 1017', limit: { context: 1000000, output: 384000 } })
  const config = goConfig('deepseek-v4.1-flash', 'fixture', def)
  assert.deepEqual(config.provider['opencode-go'].models['deepseek-v4.1-flash'], def)
  await assert.rejects(() => fetchGoModel('missing-model', 'fixture', fakeFetch), /not available/)
})

test('formatGoError reports error type and status without leaking secrets', () => {
  const err = new Error('Bearer secret-token-123', { cause: { data: { statusCode: 429 } } })
  err.name = 'APIError'
  const message = formatGoError(err)
  assert.match(message, /APIError/)
  assert.match(message, /HTTP 429/)
  assert.equal(message.includes('secret-token-123'), false)
})

test('askGo passes variant and askGoSafe records TimeoutError without aborting', async () => {
  let seenVariant
  const session = {
    create: async () => ({ data: { id: 'trial' } }),
    prompt: async ({ variant }) => {
      seenVariant = variant
      return { data: { info: {}, parts: [{ type: 'text', text: 'MERGED [P1]' }] } }
    },
    delete: async () => {},
  }
  assert.equal(await askGo({ session }, 'deepseek-v4.1-flash', 'q', 'low'), 'MERGED [P1]')
  assert.equal(seenVariant, 'low')

  const failingSession = {
    create: async () => ({ data: { id: 'trial' } }),
    prompt: async () => {
      const err = new Error('timed out')
      err.name = 'TimeoutError'
      throw err
    },
    delete: async () => {},
  }
  assert.equal(await askGoSafe({ session: failingSession }, 'deepseek-v4.1-flash', 'q', 'low'), 'ERROR: TimeoutError')
})
