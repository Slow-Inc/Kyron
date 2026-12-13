import { createInterface } from 'node:readline'
import { startRuntime } from '../opencode/fixture.mjs'
import { runPrompt } from '../opencode/runtime.mjs'

export function goConfig(id, key) {
  if (!key?.trim()) throw Error('Missing OPENCODE_GO_API_KEY')
  if (!id || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw Error('Invalid Go model ID')
  const model = 'opencode-go/' + id
  return {
    enabled_providers: ['opencode-go'],
    provider: { 'opencode-go': { options: { apiKey: key } } },
    model, small_model: model,
    permission: { '*': 'deny' }, share: 'disabled', autoupdate: false, snapshot: false,
  }
}

export function askGo(client, modelID, text) {
  return runPrompt(client, text, undefined, false, { providerID: 'opencode-go', modelID })
}

async function main(id) {
  const config = goConfig(id, process.env.OPENCODE_GO_API_KEY)
  let cleanup
  try {
    const { client } = await startRuntime(config, fn => { cleanup = fn })
    const { data } = await client.provider.list({})
    const provider = data.all.find(item => item.id === 'opencode-go')
    if (!Object.hasOwn(provider?.models ?? {}, id)) throw Error('Model not available in runtime')
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of lines) {
      const answer = await askGo(client, id, JSON.parse(line))
      console.log(JSON.stringify(answer))
    }
  } finally {
    await cleanup?.()
  }
}

if (import.meta.main) main(process.argv[2]).catch(() => {
  console.error('OpenCode Go trial failed. Check OPENCODE_GO_API_KEY, model availability and quota.')
  process.exitCode = 1
})
