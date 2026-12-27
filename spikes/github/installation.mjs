import { sign } from 'node:crypto'
import { createSandbox } from './webhook.mjs'

function appJwt({ appId, privateKey }) {
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const header = encode({ alg: 'RS256', typ: 'JWT' })
  const claims = encode({ iat: now - 60, exp: now + 300, iss: String(appId) })
  const data = header + '.' + claims
  return data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')
}

export function createProbe(config, send = fetch) {
  const { installationId, repositoryId, repository, pr, issue } = config
  const deliveries = new Set()
  async function github(path, token, method = 'GET', data) {
    const response = await send('https://api.github.com' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10', 'Content-Type': 'application/json',
        'User-Agent': 'kyron-sandbox',
      },
      body: JSON.stringify(data),
    })
    if (!response.ok) throw Object.assign(new Error('GitHub HTTP ' + response.status), { status: response.status })
    if (method !== 'DELETE') return response.json()
  }

  return async request => {
    // Rebuilt per request so createProbe's `deliveries` set stays the sole replay guard
    // and can delete `id` on reconcile failure to allow GitHub webhook retries.
    const sandbox = createSandbox(config)
    const { status } = await sandbox.receive(request)
    if (status !== 200) return { status }
    const [received] = sandbox.snapshot()
    if (received.number !== pr) return { status: 403 }
    const id = request.headers.get('x-github-delivery')
    if (deliveries.has(id)) return { status: 204 }
    deliveries.add(id)
    try {
      return await reconcile(received)
    } catch (error) {
      deliveries.delete(id)
      throw error
    }
  }

  async function reconcile(received) {
    if (config.control) {
      try {
        await github('/repos/' + config.control + '/installation', appJwt(config))
        throw new Error('Control repository has an installation')
      } catch (error) {
        if (error.status !== 404) throw error
      }
    }
    const { token } = await github('/app/installations/' + installationId + '/access_tokens', appJwt(config), 'POST', {
      repository_ids: [repositoryId], permissions: { pull_requests: 'read', issues: 'read' },
    })
    if (!token) throw new Error('Missing installation token')
    try {
      const path = '/repos/' + repository
      const current = await github(path + '/pulls/' + pr, token)
      const ticket = await github(path + '/issues/' + issue, token)
      const matched = current.number === pr && current.base?.repo?.id === repositoryId &&
        current.title === received.title && current.state === received.state &&
        ticket.number === issue && !ticket.pull_request
      return { status: 200, matched, pr, issue, ...(config.control && { controlStatus: 404 }) }
    } finally {
      await github('/installation/token', token, 'DELETE')
    }
  }
}
