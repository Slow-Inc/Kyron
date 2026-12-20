import { createInterface } from 'node:readline'
import { startRuntime } from '../opencode/fixture.mjs'
import { runPrompt } from '../opencode/runtime.mjs'

export function goConfig(id, key, modelDef) {
  if (!key?.trim()) throw Error('Missing OPENCODE_GO_API_KEY')
  if (!id || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw Error('Invalid Go model ID')
  const model = 'opencode-go/' + id
  return {
    enabled_providers: ['opencode-go'],
    provider: {
      'opencode-go': {
        options: { apiKey: key },
        ...(modelDef && { models: { [id]: modelDef } }),
      },
    },
    model, small_model: model,
    permission: { '*': 'deny' }, share: 'disabled', autoupdate: false, snapshot: false,
  }
}

export const goRuntimeOptions = { allowModelsFetch: true }

export async function fetchGoModel(id, key, fetchImpl = fetch) {
  const res = await fetchImpl('https://opencode.ai/zen/go/v1/models', {
    headers: { Authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw Error('Failed to fetch OpenCode Go catalog')
  const { data } = await res.json()
  const entry = data?.find(item => item.id === id)
  if (!entry) throw Error('Model not available in OpenCode Go catalog')
  const efforts = entry.capabilities?.reasoning?.effort
  const variants = Array.isArray(efforts) && efforts.length
    ? Object.fromEntries(efforts.map(level => [level, { reasoningEffort: level }]))
    : undefined
  return {
    name: entry.name ?? id,
    ...(entry.limit && { limit: entry.limit }),
    ...(entry.capabilities?.reasoning?.supported && { reasoning: true }),
    ...(variants && { variants }),
  }
}

export function askGo(client, modelID, text, variant) {
  return runPrompt(client, text, undefined, false, { providerID: 'opencode-go', modelID }, variant)
}

export async function askGoSafe(client, modelID, text, variant) {
  try {
    return await askGo(client, modelID, text, variant)
  } catch (error) {
    const name = error?.name || 'Error'
    const status = error?.cause?.data?.statusCode ?? error?.statusCode
    return status ? `ERROR: ${name} HTTP ${status}` : `ERROR: ${name}`
  }
}

export function formatGoError(error) {
  const name = error?.name || 'Error'
  const status = error?.cause?.data?.statusCode ?? error?.statusCode
  const detail = [name, status ? `HTTP ${status}` : ''].filter(Boolean).join(' ')
  return `OpenCode Go trial failed (${detail}). Check OPENCODE_GO_API_KEY, model availability and quota.`
}

async function main(id, variant) {
  const key = process.env.OPENCODE_GO_API_KEY
  if (!key?.trim()) throw Error('Missing OPENCODE_GO_API_KEY')
  const modelDef = await fetchGoModel(id, key)
  const config = goConfig(id, key, modelDef)
  let cleanup
  let lines
  try {
    const { client } = await startRuntime(config, fn => { cleanup = fn }, goRuntimeOptions)
    const { data } = await client.provider.list({})
    const provider = data.all.find(item => item.id === 'opencode-go')
    if (!Object.hasOwn(provider?.models ?? {}, id)) throw Error('Model not available in runtime')
    lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of lines) {
      const answer = await askGoSafe(client, id, JSON.parse(line), variant)
      console.log(JSON.stringify(answer))
    }
  } finally {
    lines?.close()
    await cleanup?.()
  }
}

if (import.meta.main) main(process.argv[2], process.argv[3]).catch(error => {
  console.error(formatGoError(error))
  process.exit(1)
})
