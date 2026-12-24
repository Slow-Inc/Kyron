import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpencodeClient } from '@opencode-ai/sdk/v2/client'

// A deterministic streaming model. Only synthetic test prompts belong here.
export async function startFixture(t, { gateway, calls = [] } = {}) {
  const requests = []
  const registryRequests = []
  const stream = new EventEmitter()
  const model = createServer(async (req, res) => {
    if (req.url.startsWith('/npm/')) {
      registryRequests.push(req.url)
      res.writeHead(404)
      return res.end()
    }
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(body)
    if (body.includes('test-bad-model')) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'invalid test model' } }))
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = (delta, finish_reason) => 'data: ' + JSON.stringify({
      id: 'test', object: 'chat.completion.chunk', model: 'fixture', created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n'
    const call = calls[requests.length - 1]
    if (call) {
      const fn = { name: call.name, arguments: JSON.stringify(call.args) }
      res.write(event({ role: 'assistant', tool_calls: [
        { index: 0, id: 'call_' + requests.length, type: 'function', function: fn },
      ] }, null))
      return res.end(event({}, 'tool_calls') + 'data: [DONE]\n\n')
    }
    res.write(event({ role: 'assistant', content: 'fixture reply' }, null))
    if (body.includes('test-hang')) {
      res.once('close', () => stream.emit('stopped'))
      stream.emit('started')
      return
    }
    res.end(event({}, 'stop') + 'data: [DONE]\n\n')
  })
  t.after(() => {
    model.close()
    model.closeAllConnections()
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const origin = 'http://127.0.0.1:' + model.address().port
  const modelUrl = origin + '/v1'
  const config = {
    enabled_providers: ['localtest'],
    provider: {
      localtest: {
        npm: '@ai-sdk/openai-compatible', name: 'Local test',
        options: { baseURL: modelUrl, apiKey: 'fixture' },
        models: { fixture: { name: 'fixture', limit: { context: 32000, output: 256 } } },
      },
    },
    model: 'localtest/fixture',
    permission: { '*': 'deny', ...(gateway && { kyron_project_get_progress: 'allow' }) },
    ...(gateway && { mcp: { kyron: gateway } }),
    share: 'disabled', autoupdate: false, snapshot: false,
  }
  const runtime = await startRuntime(config, cleanup => t.after(cleanup), { registry: origin + '/npm/' })
  return { ...runtime, requests, registryRequests, stream, modelUrl }
}

export function runtimeEnv(home, config, password, { allowModelsFetch = false, registry } = {}) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TMP: home, TEMP: home, TMPDIR: home,
    XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'),
    XDG_CACHE_HOME: join(home, 'cache'), XDG_STATE_HOME: join(home, 'state'),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_SERVER_PASSWORD: password,
    ...(allowModelsFetch ? {} : { OPENCODE_DISABLE_MODELS_FETCH: '1' }),
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    // On the first request 1.18.15 installs @opencode-ai/plugin with npm on its main thread, and the
    // server stops answering within a minute. Offline mode makes that install fail at once.
    npm_config_offline: 'true', npm_config_cache: join(home, 'npm-cache'),
    ...(registry && { npm_config_registry: registry }),
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_DISABLE_EXTERNAL_SKILLS: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1',
  }
}

export async function startRuntime(config, onCleanup, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'tk-opencode-'))
  const password = options.password ?? randomUUID()
  let child
  onCleanup(async () => {
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const windows = process.platform === 'win32'
  const platform = windows ? 'windows' : process.platform
  const binName = windows ? 'opencode.exe' : 'opencode'
  const pkgName = 'opencode-' + platform + '-' + process.arch
  let binaryPath = join(process.cwd(), 'node_modules', pkgName, 'bin', binName)
  if (!existsSync(binaryPath)) {
    const bunStore = join(process.cwd(), 'node_modules', '.bun')
    if (existsSync(bunStore)) {
      const match = readdirSync(bunStore).find(entry => entry.startsWith(pkgName + '@'))
      if (match) {
        const candidate = join(bunStore, match, 'node_modules', pkgName, 'bin', binName)
        if (existsSync(candidate)) binaryPath = candidate
      }
    }
  }
  child = spawn(binaryPath, ['serve', '--pure', '--hostname=127.0.0.1', '--port=' + (options.port ?? 0)], {
    cwd: home, windowsHide: true,
    env: runtimeEnv(home, config, password, options),
  })
  const baseUrl = await new Promise((resolve, reject) => {
    let log = ''
    const timer = setTimeout(() => reject(new Error('OpenCode startup timed out')), 20000)
    child.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', () => {
      clearTimeout(timer)
      reject(new Error('OpenCode exited during startup' + (options.port ? `. Is port ${options.port} already in use?` : '')))
    })
    child.stderr.resume()
    child.stdout.on('data', chunk => {
      log += chunk
      const url = log.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)\s/)?.[1]
      if (url) {
        clearTimeout(timer)
        resolve(url)
      }
    })
  })
  const client = createOpencodeClient({
    baseUrl, throwOnError: true,
    headers: { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') },
  })
  return { client, baseUrl, home, child }
}
