import { writeFile } from 'node:fs/promises'

export function createTrial(token, { start, end }, send = fetch, receipt) {
  async function post(path, body) {
    const res = await send('https://www.googleapis.com/calendar/v3/' + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw Error('Calendar HTTP ' + res.status)
    return res.json()
  }
  async function available() {
    const result = await post('freeBusy', { timeMin: start, timeMax: end, items: [{ id: 'primary' }] })
    const primary = result.calendars?.primary
    if (!Array.isArray(primary?.busy) || primary.errors?.length) throw Error('Unavailable')
    return primary.busy.length === 0
  }
  let started = false
  async function book(approved) {
    if (approved !== true) throw Error('Approval required')
    if (started) throw Error('Already attempted')
    started = true
    if (!await available()) throw Error('Conflict')
    const id = crypto.randomUUID().replaceAll('-', '')
    const record = (state, flag = 'w') => receipt && writeFile(receipt,
      JSON.stringify({ id, start, end, state }), { flag, mode: 0o600 })
    await record('attempted', 'wx')
    const calendar = await post('calendars', { summary: 'KYRON Sandbox', timeZone: 'Asia/Bangkok' })
    if (!calendar.id || calendar.id === 'primary') throw Error('Invalid calendar')
    const event = await post('calendars/' + encodeURIComponent(calendar.id) + '/events?sendUpdates=none', {
      id, summary: 'KYRON Calendar Test', visibility: 'private', reminders: { useDefault: false },
      start: { dateTime: start }, end: { dateTime: end },
    })
    if (event.id !== id || event.status !== 'confirmed') throw Error('Unconfirmed')
    await record('confirmed')
    return event
  }
  return { available, book }
}
