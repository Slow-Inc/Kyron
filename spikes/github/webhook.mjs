import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const positiveId = z.int().positive()
const event = z.object({
  installation: z.object({ id: positiveId }),
  repository: z.object({ id: positiveId }),
  pull_request: z.object({ number: positiveId, title: z.string(), state: z.enum(['open', 'closed']) }),
})

function authenticated(raw, signature, secret) {
  if (!/^sha256=[0-9a-f]{64}$/.test(signature)) return false
  const digest = createHmac('sha256', secret).update(raw).digest()
  return timingSafeEqual(digest, Buffer.from(signature.slice(7), 'hex'))
}

// Each sandbox owns one repository and a process-local delivery history.
export function createSandbox(config) {
  const { secret, installationId, repositoryId } = z.object({
    secret: z.string().min(1), installationId: positiveId, repositoryId: positiveId,
  }).parse(config)
  const prs = new Map()
  const deliveries = new Set()
  return {
    async receive(request) {
      const signature = request.headers.get('x-hub-signature-256')
      const raw = Buffer.from(await request.arrayBuffer())
      if (!authenticated(raw, signature, secret)) return new Response(null, { status: 401 })
      if (request.headers.get('x-github-event') === 'ping') return new Response(null, { status: 204 })
      const id = request.headers.get('x-github-delivery')
      if (!id || request.headers.get('x-github-event') !== 'pull_request') {
        return new Response(null, { status: 400 })
      }
      let payload
      try {
        payload = event.parse(JSON.parse(raw.toString('utf8')))
      } catch {
        return new Response(null, { status: 400 })
      }
      if (payload.installation.id !== installationId || payload.repository.id !== repositoryId) {
        return new Response(null, { status: 403 })
      }
      if (deliveries.has(id)) return new Response(null, { status: 204 })
      deliveries.add(id)
      prs.set(payload.pull_request.number, payload.pull_request)
      return new Response(null, { status: 200 })
    },
    snapshot: () => structuredClone([...prs.values()]),
  }
}
