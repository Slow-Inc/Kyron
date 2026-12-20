import { createServer } from 'node:http'
import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createProbe } from './installation.mjs'

export function serve(probe, port = 8787, report = console.log) {
  const server = createServer(async (req, res) => {
    if (req.url !== '/github') return res.writeHead(404).end()
    if (req.method !== 'POST') return res.writeHead(405).end()
    const chunks = []
    let size = 0
    try {
      for await (const chunk of req) {
        size += chunk.length
        if (size > 1024 * 1024) return res.writeHead(413).end()
        chunks.push(chunk)
      }
      const result = await probe(new Request('http://127.0.0.1/github', {
        method: 'POST', headers: req.headers, body: Buffer.concat(chunks),
      }))
      report(result)
      res.writeHead(result.status).end()
    } catch {
      report('GitHub check failed. Verify app permissions, network and installation settings.')
      res.writeHead(502).end()
    }
  })
  return server.listen(port, '127.0.0.1')
}

export function readSettings(env) {
  function positive(name) {
    const n = Number(env[name])
    if (!Number.isSafeInteger(n) || n < 1) throw new Error('Missing or invalid ' + name)
    return n
  }
  const appId = positive('GITHUB_APP_ID')
  function repo(value, key) {
    if (!value || !/^[\w-]+\/[\w.-]+$/.test(value) || /\/\.{1,2}$/.test(value)) {
      throw new Error('Invalid ' + key)
    }
    return value
  }
  const repository = repo(env.GITHUB_SANDBOX_REPO, 'GITHUB_SANDBOX_REPO')
  const control = env.GITHUB_CONTROL_REPO && repo(env.GITHUB_CONTROL_REPO, 'GITHUB_CONTROL_REPO')
  if (control?.toLowerCase() === repository.toLowerCase()) throw new Error('Use different repositories')
  const installationId = positive('GITHUB_INSTALLATION_ID')
  const repositoryId = positive('GITHUB_REPOSITORY_ID')
  const issue = positive('GITHUB_ISSUE_NUMBER')
  const pr = positive('GITHUB_PR_NUMBER')
  if (issue === pr) throw new Error('Use different PR and issue numbers')
  const secret = env.GITHUB_WEBHOOK_SECRET
  if (!secret?.trim()) throw new Error('Missing GITHUB_WEBHOOK_SECRET')
  let privateKey
  try {
    privateKey = createPrivateKey(readFileSync(env.GITHUB_APP_PRIVATE_KEY_PATH))
    if (privateKey.asymmetricKeyType !== 'rsa') throw new Error()
  } catch {
    throw new Error('Check GITHUB_APP_PRIVATE_KEY_PATH and RSA key')
  }
  return { appId, installationId, repositoryId, repository, control, issue, pr, secret, privateKey }
}

if (import.meta.main) {
  try {
    const config = readSettings(process.env)
    const server = serve(createProbe(config))
    server.once('listening', () => console.log('Ready on http://127.0.0.1:8787/github'))
    server.once('error', () => {
      console.error('Cannot start local webhook receiver')
      process.exitCode = 1
    })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
