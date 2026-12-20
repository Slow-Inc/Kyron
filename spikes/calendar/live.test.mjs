import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { handle } from './live.mjs'

test('only the browser that started OAuth can approve its displayed booking once', async t => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  let writes = 0
  const send = async (url, init) => {
    if (url.includes('/token')) return Response.json({ access_token: 'secret-token',
      scope: 'https://www.googleapis.com/auth/calendar.freebusy https://www.googleapis.com/auth/calendar.app.created' })
    if (url.endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy: [] } } })
    writes++
    if (url.endsWith('/calendars')) return Response.json({ id: 'sandbox' })
    return Response.json({ id: JSON.parse(init.body).id, status: 'confirmed' })
  }
  server.on('request', handle({ redirect: origin + '/oauth/google/callback', clientId: 'test',
    clientSecret: 'fixture' }, send, () => {}))
  const post = (path, cookie, from = origin) => fetch(origin + path, {
    method: 'POST', redirect: 'manual', headers: { origin: from, cookie },
  })
  const auth = await post('/organizer', '')
  const cookie = auth.headers.get('set-cookie').split(';')[0]
  const state = new URL(auth.headers.get('location')).searchParams.get('state')
  const callback = origin + '/oauth/google/callback?code=trial&state=' + state
  assert.equal((await fetch(callback)).status, 403)
  const page = await (await fetch(callback, { headers: { cookie } })).text()
  assert.ok(!page.includes('secret-token'))
  const action = page.match(/action="(\/approve\/[a-f0-9]+)"/)[1]
  assert.equal((await post(action, cookie, 'https://other.invalid')).status, 403)
  assert.equal((await post(action, '')).status, 403)
  assert.equal(writes, 0)
  assert.equal((await post(action, cookie)).status, 200)
  assert.equal((await post(action, cookie)).status, 403)
  assert.equal(writes, 2)
})
