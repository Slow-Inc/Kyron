import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ChannelType, Collection, Events, PermissionsBitField } from 'discord.js'
import { run } from './live.mjs'

test('Discord buttons gate a muted connection and withdrawal destroys it', async t => {
  const scope = { guildId: 'g', botId: 'bot', channelId: 'text', actorId: 'a' }
  const me = { voice: { channelId: null } }
  const permissionsFor = () => new PermissionsBitField(['ViewChannel', 'SendMessages', 'Connect'])
  const room = { id: 'voice', type: ChannelType.GuildVoice, name: 'meeting-test', permissionsFor }
  const notice = { id: 'notice', edit: async () => {} }
  let buttons
  const text = { id: 'text', type: ChannelType.GuildText, permissionsFor, async send(data) {
    buttons = data.components[0].toJSON().components.map(c => c.custom_id)
    return notice
  } }
  const states = new Collection(['a','b'].map(id => [id, { id, channelId: room.id, member: { user: { id } } }]))
  const guild = { id: 'g', members: { me }, available: true, voiceStates: { cache: states },
    channels: { cache: new Collection([[room.id, room], [text.id, text]]) } }
  const client = Object.assign(new EventEmitter(), { user: { id: 'bot' }, isReady: () => true,
    guilds: { cache: new Collection([['g', guild]]) }, destroy: async () => {} })
  let joined, destroyed = false
  const users = []
  const connection = Object.assign(new EventEmitter(), {
    state: { status: 'ready' },
    destroy() { destroyed = true },
    receiver: { subscribe(id) { users.push(id); return new PassThrough() } },
  })
  const logs = []
  await run(client, scope, options => {
    joined = options
    me.voice.channelId = room.id
    return connection
  }, line => logs.push(line))
  const click = (id, customId) => client.listeners(Events.InteractionCreate)[0]({
    ...scope, message: notice, customId, user: { id }, isButton: () => true,
    reply: async () => {}, deferUpdate: async () => {},
  })
  t.after(async () => { if (!destroyed) await click('a', buttons[1]) })
  await click('a', buttons[0])
  await click('b', 'stale')
  await click('unknown', buttons[0])
  assert.equal(joined, undefined)
  await click('b', buttons[0])
  assert.ok(joined.selfMute && joined.daveEncryption && !joined.selfDeaf)
  await wait(120)
  assert.deepEqual(users, [])
  connection.voicePrivacyCode = 'fixture'
  const deadline = Date.now() + 2000
  while (users.length < 2 && Date.now() < deadline) await wait(20)
  assert.deepEqual(users, ['a','b'])
  await click('a', buttons[1])
  assert.ok(destroyed)
  assert.equal(JSON.parse(logs.at(-1)).reason, 'withdrawn')
})
