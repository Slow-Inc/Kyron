import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createTrial } from './calendar.mjs'

const slot = { start: '2030-03-01T03:00:00.000Z', end: '2030-03-01T03:15:00.000Z' }
test('parallel confirmations cannot create a second calendar or event', async () => {
  const { trial, calls } = fixture()
  const results = await Promise.allSettled([trial.book(true), trial.book(true)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(calls.filter(c => c.url.includes('/events?')).length, 1)
})

test('a conflict after showing the slot prevents all writes', async () => {
  const primary = { busy: [] }
  const { trial, calls } = fixture({ primary })
  assert.ok(await trial.available())
  primary.busy.push(slot)
  await assert.rejects(trial.book(true), /Conflict/)
  assert.equal(calls.length, 2)
})

test('no explicit confirmation means no calendar or event', async () => {
  const { trial, calls } = fixture()
  for (const input of [undefined, false, 'false']) {
    await assert.rejects(trial.book(input), /Approval required/)
  }
  assert.equal(calls.length, 0)
})

test('an access error with an empty busy list never implies availability', async () => {
  const { trial } = fixture({ primary: { busy: [], errors: [{ reason: 'notFound' }] } })
  await assert.rejects(trial.available(), /Unavailable/)
})

function fixture(options = {}) {
  const calls = []
  const send = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body })
    if (url.endsWith('/freeBusy')) {
      return Response.json({ calendars: { primary: options.primary ?? { busy: [] } } })
    }
    if (url.endsWith('/calendars')) {
      return Response.json({ id: options.calendarId ?? 'sandbox@group.calendar.google.com' })
    }
    if (options.timeout && url.includes('/events?')) throw Error('Timeout')
    if (url.includes('/events?')) {
      return Response.json({ ...body, ...(options.event ?? { status: 'confirmed' }) })
    }
    throw Error('Unexpected write')
  }
  return { calls, trial: createTrial('fixture-token', slot, send, options.receipt) }
}

test('an uncertain event write blocks another booking even after restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kyron-calendar-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const receipt = join(dir, 'attempt.json')
  await assert.rejects(fixture({ receipt, timeout: true }).trial.book(true), /Timeout/)
  const { trial, calls } = fixture({ receipt })
  await assert.rejects(trial.book(true), /EEXIST/)
  assert.equal(calls.length, 1)
})

test('one confirmation creates a private event with no guests or reminders on a new calendar', async () => {
  const { trial, calls } = fixture()
  const event = await trial.book(true)
  const write = calls.at(-1)
  assert.ok(write.url.endsWith('/sandbox%40group.calendar.google.com/events?sendUpdates=none'))
  assert.deepEqual(event.start, { dateTime: slot.start })
  assert.deepEqual(event.end, { dateTime: slot.end })
  assert.equal(write.body.visibility, 'private')
  assert.equal(write.body.attendees, undefined)
  assert.deepEqual(write.body.reminders, { useDefault: false })
})

test('a free/busy lookup reads only primary availability and creates nothing', async () => {
  const { trial, calls } = fixture()
  assert.equal(await trial.available(), true)
  assert.deepEqual(calls, [{
    url: 'https://www.googleapis.com/calendar/v3/freeBusy',
    body: { timeMin: slot.start, timeMax: slot.end, items: [{ id: 'primary' }] },
  }])
})

test('rejects an invalid calendar id or an unconfirmed event', async () => {
  for (const calendarId of ['', 'primary']) {
    await assert.rejects(fixture({ calendarId }).trial.book(true), /Invalid calendar/)
  }
  await assert.rejects(
    fixture({ event: { status: 'tentative' } }).trial.book(true),
    /Unconfirmed/,
  )
  await assert.rejects(
    fixture({ event: { id: 'wrong-id', status: 'confirmed' } }).trial.book(true),
    /Unconfirmed/,
  )
})
