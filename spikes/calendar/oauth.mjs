import { randomBytes, createHash } from 'node:crypto'

const free = 'https://www.googleapis.com/auth/calendar.freebusy'
const write = 'https://www.googleapis.com/auth/calendar.app.created'

export function createFlow({ clientId, clientSecret, redirect }, send = fetch) {
  let pending
  function begin(organizer) {
    const state = randomBytes(32).toString('hex')
    const verifier = randomBytes(48).toString('base64url')
    pending = { state, organizer, verifier, expires: Date.now() + 600000 }
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256', access_type: 'online', prompt: 'select_account consent',
      response_type: 'code', scope: organizer ? free + ' ' + write : free })
    return url
  }
  async function finish({ code, error, state }) {
    if (!pending || state !== pending.state || Date.now() >= pending.expires) throw Error('Invalid state')
    const { organizer, verifier } = pending
    pending = undefined
    if (error || !code) throw Error('Denied')
    const res = await send('https://oauth2.googleapis.com/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId,
        client_secret: clientSecret, code, code_verifier: verifier, redirect_uri: redirect }),
    })
    if (!res.ok) throw Error('Token exchange failed')
    const data = await res.json()
    const granted = new Set(data.scope?.split(' '))
    if (!data.access_token || !granted.has(free) || (organizer && !granted.has(write))) {
      throw Error('Missing scope')
    }
    return { token: data.access_token, organizer }
  }
  return { begin, finish }
}
