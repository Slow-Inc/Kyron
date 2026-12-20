import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { DAVESession, DAVE_PROTOCOL_VERSION } from '@snazzah/davey'
import { createRound } from './round.mjs'

test('native DAVE can generate a fresh key package', () => {
  const session = new DAVESession(DAVE_PROTOCOL_VERSION, '123456789012345678', '123456789012345679')
  assert.ok(session.getSerializedKeyPackage().length > 0)
})

function setup() {
  let ms = 0
  let members = ['a', 'b']
  let encrypted = true
  const tracks = new Map()
  const round = createRound({
    host: 'a', members: () => members, now: () => ms,
    encrypted: () => encrypted,
    subscribe(id) {
      const stream = new PassThrough({ objectMode: true })
      tracks.set(id, stream)
      return stream
    },
  })
  return { round, tracks, advance: delta => { ms += delta },
    move: ids => { members = ids }, downgrade: () => { encrypted = false } }
}

test('no subscription without two distinct members and DAVE', () => {
  const { round, tracks, downgrade } = setup()
  assert.equal(round.consent('other'), false)
  round.consent('a')
  round.consent('a')
  assert.equal(round.ready(), false)
  assert.equal(round.phase, 'waiting')
  assert.equal(tracks.size, 0)
  round.consent('b')
  downgrade()
  assert.equal(round.ready(), false)
  assert.equal(tracks.size, 0)
})

test('timeout and refusal invalidate the entire round', () => {
  for (const reason of ['timeout', 'withdrawn']) {
    const { round, advance } = setup()
    round.consent('a')
    if (reason === 'timeout') advance(60001)
    else round.stop(reason)
    assert.equal(round.consent('b'), false)
    assert.equal(round.phase, 'stopped')
  }
})

test('synthetic overlap and gaps use relative time without storing payloads', () => {
  const { round, tracks, advance } = setup()
  round.consent('a')
  round.consent('b')
  assert.equal(round.ready(), true)
  const send = id => tracks.get(id).write(Buffer.from('synthetic-payload'))
  send('a')
  advance(10)
  send('b')
  advance(300)
  send('a')
  const result = round.stop('manual')
  assert.equal(result.overlapBins, 1)
  assert.equal(result.tracks[0].packets, 2)
  assert.deepEqual(result.tracks[0].gaps, [[0, 310]])
  assert.ok(!JSON.stringify(result).includes('synthetic-payload'))
  assert.ok(tracks.get('a').destroyed)
})

test('membership changes, connection loss and withdrawal require a fresh round', () => {
  for (const cause of ['join', 'leave', 'disconnect', 'withdrawn', 'unknown', 'downgrade', 'error']) {
    const { round, move, tracks, downgrade } = setup()
    round.consent('a')
    round.consent('b')
    round.ready()
    if (cause === 'join') move(['a','b','c'])
    else if (cause === 'leave') move(['a'])
    else if (cause === 'unknown') move(null)
    else if (cause === 'downgrade') downgrade()
    else if (cause === 'error') tracks.get('a').emit('error', new Error('fixture'))
    else round.stop(cause)
    round.check()
    assert.ok([...tracks.values()].every(s => s.destroyed))
    assert.equal(round.ready(), false)
    assert.equal(round.consent('a'), false)
  }
})
