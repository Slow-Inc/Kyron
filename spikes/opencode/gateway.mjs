import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

const input = z.strictObject({ projectId: z.string().min(1).max(64) })
const name = 'project_get_progress'

// One isolated test runtime per grant. Identity never comes from model arguments.
export async function startGateway(t, context, now = Date.now) {
  const token = randomUUID()
  const grants = new Map([[token, { ...context, expires: now() + 45000, remaining: 8 }]])
  const decisions = []
  const http = createServer(async (req, res) => {
    if (req.headers.origin || req.headers.host !== '127.0.0.1:' + http.address().port || req.url !== '/mcp') {
      return res.writeHead(403).end()
    }
    const key = /^Bearer (.+)$/.exec(req.headers.authorization)?.[1]
    const active = () => {
      const grant = grants.get(key)
      return grant && grant.expires > now() ? grant : undefined
    }
    if (!active()) return res.writeHead(401).end()
    if (req.method !== 'POST') return res.writeHead(405).end()
    const server = new Server({ name: 'kyron', version: '0.0.1' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name, description: 'Read project progress', inputSchema: z.toJSONSchema(input) }],
    }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const grant = active()
      const args = input.safeParse(params.arguments)
      function deny(reason) {
        decisions.push(reason)
        return { isError: true, content: [{ type: 'text', text: 'Access denied' }] }
      }
      if (!grant || grant.remaining <= 0) return deny('inactive')
      grant.remaining--
      if (params.name !== name || !args.success) return deny('invalid')
      if (args.data.projectId !== grant.projectId) return deny('forbidden')
      decisions.push('allowed')
      const result = {
        data: { projectId: grant.projectId, completed: 7 },
        sources: ['fixture-progress-42'], observedAt: new Date().toISOString(),
        freshness: 'current', warnings: [],
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => void server.close())
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  t.after(() => {
    grants.clear()
    http.close()
    http.closeAllConnections()
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const config = {
    type: 'remote', url: 'http://127.0.0.1:' + http.address().port + '/mcp',
    headers: { Authorization: 'Bearer ' + token }, oauth: false,
  }
  return { config, decisions, revoke: () => grants.delete(token) }
}
