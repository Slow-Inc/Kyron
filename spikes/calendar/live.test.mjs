import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('supports /read, busy slots, existing receipts, and /cancel without creating events', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kyron-cal-live-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const receipt = join(dir, 'receipt.json')
  let blockWindow = false
  let writes = 0
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const send = async (url, init) => {
    if (url.includes('/token')) {
      return Response.json({
        access_token: 'secret-token',
        scope: 'https://www.googleapis.com/auth/calendar.freebusy https://www.googleapis.com/auth/calendar.app.created',
      })
    }
    if (url.endsWith('/freeBusy')) {
      const { timeMin, timeMax } = JSON.parse(init.body)
      const busy = blockWindow ? [{ start: timeMin, end: timeMax }] : []
      return Response.json({ calendars: { primary: { busy } } })
    }
    writes++
    throw new Error('Unexpected write')
  }
  server.on('request', handle({ redirect: origin + '/oauth/google/callback', clientId: 'test',
    clientSecret: 'fixture', receipt }, send, () => {}))
  const post = (path, cookie = '') => fetch(origin + path, {
    method: 'POST', redirect: 'manual', headers: { origin, cookie },
  })
  const runFlow = async startPath => {
    const auth = await post(startPath)
    const cookie = auth.headers.get('set-cookie').split(';')[0]
    const state = new URL(auth.headers.get('location')).searchParams.get('state')
    const cb = await fetch(origin + '/oauth/google/callback?code=trial&state=' + state, { headers: { cookie } })
    return { cookie, status: cb.status, html: await cb.text() }
  }

  // 1. /read verifies availability without showing a booking button.
  const readRes = await runFlow('/read')
  assert.equal(readRes.status, 200)
  assert.ok(readRes.html.includes('ช่วงนี้ว่าง'))
  assert.ok(!readRes.html.includes('/approve/'))

  // 2. /organizer with a busy slot overlapping the requested window reports unavailable and skips booking.
  blockWindow = true
  const busyRes = await runFlow('/organizer')
  assert.equal(busyRes.status, 200)
  assert.ok(busyRes.html.includes('ช่วงนี้ไม่ว่าง'))

  // 3. /organizer with a free slot then POST /cancel clears the session so /approve is rejected.
  blockWindow = false
  const cancelFlow = await runFlow('/organizer')
  const approveAction = cancelFlow.html.match(/action="(\/approve\/[a-f0-9]+)"/)[1]
  assert.ok(cancelFlow.html.includes('/cancel'))
  const cancelled = await post('/cancel', cancelFlow.cookie)
  assert.equal(cancelled.status, 200)
  assert.ok((await cancelled.text()).includes('ยกเลิกแล้ว'))
  assert.equal((await post(approveAction, cancelFlow.cookie)).status, 403)

  // 4. Existing receipt blocks a second booking prompt.
  await writeFile(receipt, JSON.stringify({ state: 'attempted' }))
  const receiptRes = await runFlow('/organizer')
  assert.equal(receiptRes.status, 200)
  assert.ok(receiptRes.html.includes('พบการจองครั้งก่อน'))
  assert.equal(writes, 0)
})
