import test from 'node:test'
import assert from 'node:assert/strict'
import { createFlow } from './oauth.mjs'

const settings = { clientId: 'fixture', clientSecret: 'fixture', redirect: 'http://127.0.0.1:8788/oauth/google/callback' }
const free = 'https://www.googleapis.com/auth/calendar.freebusy'
const write = 'https://www.googleapis.com/auth/calendar.app.created'

function setup(scope = free) {
  const calls = []
  const flow = createFlow(settings, async (url, init) => {
    calls.push({ url, init })
    return Response.json({ access_token: 'fixture', scope, expires_in: 3600 })
  })
  return { flow, calls }
}

test('a denied Google consent or wrong state cannot trigger any API calls', async () => {
  const { flow, calls } = setup()
  const state = flow.begin(false).searchParams.get('state')
  assert.ok(state)
  await assert.rejects(flow.finish({ state: 'wrong', code: 'fake' }))
  await assert.rejects(flow.finish({ state, error: 'access_denied' }))
  assert.equal(calls.length, 0)
})

test('read-only login uses PKCE and a single-use code even with a broader grant', async () => {
  const { flow, calls } = setup(free + ' ' + write)
  const params = flow.begin(false).searchParams
  assert.equal(params.get('scope'), free)
  assert.equal(params.get('code_challenge_method'), 'S256')
  const response = { code: 'one', state: params.get('state') }
  assert.equal((await flow.finish(response)).organizer, false)
  assert.ok(calls[0].init.body.get('code_verifier'))
  await assert.rejects(flow.finish(response))
  assert.equal(calls.length, 1)
})

test('organizer access requires both scopes and a fresh authorization', async () => {
  for (const scope of [free, write, free + ' ' + write]) {
    const { flow } = setup(scope)
    const params = flow.begin(true).searchParams
    assert.equal(params.get('scope'), free + ' ' + write)
    const login = flow.finish({ code: 'single-use', state: params.get('state') })
    if (scope === free || scope === write) await assert.rejects(login, /scope/)
    else assert.equal((await login).organizer, true)
  }
})
