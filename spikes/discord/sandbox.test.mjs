import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ApplicationCommandType, Events } from 'discord.js'
import { attachSandbox } from './live.mjs'
import { ChannelType, GatewayIntentBits, PermissionsBitField, MessageFlags } from 'discord.js'
import { createSandbox, intents, checkChannel, readConfig } from './sandbox.mjs'

const scope = { guildId: '111', channelId: '222', actorId: '333', botId: '444' }
const actor = { id: scope.actorId, bot: false }
test('registers only in the sandbox guild and never replaces an existing command', async () => {
  const created = []
  const channel = { type: ChannelType.GuildText, permissionsFor: () => new PermissionsBitField(['Administrator']) }
  const commands = []
  const guild = {
    members: { me: {} }, channels: { cache: new Map([[scope.channelId, channel]]) },
    commands: { fetch: async () => commands, create: async data => created.push(data) },
  }
  const client = Object.assign(new EventEmitter(), {
    user: { id: scope.botId }, guilds: { cache: new Map([[scope.guildId, guild]]) },
  })
  await assert.rejects(attachSandbox(client, scope), /Administrator/)
  channel.permissionsFor = () => new PermissionsBitField(['ViewChannel', 'SendMessages'])
  await assert.rejects(attachSandbox(client, { ...scope, botId: 'other' }), /application/)
  commands.push({ name: 'kyron-check', description: 'other', type: ApplicationCommandType.ChatInput })
  await assert.rejects(attachSandbox(client, scope), /replace/)
  assert.equal(created.length, 0)
  commands.pop()
  await attachSandbox(client, scope)
  assert.equal(created.length, 1)
  assert.equal(created[0].name, 'kyron-check')
  assert.equal(client.listenerCount(Events.MessageCreate), 1)
  assert.equal(client.listenerCount(Events.InteractionCreate), 1)
})
const command = {
  ...scope, user: actor, commandName: 'kyron-check', isChatInputCommand: () => true, isButton: () => false,
}
function fixture() {
  let time = 0
  const sent = []
  const send = async data => { sent.push(data) }
  const bot = createSandbox(scope, () => time)
  const message = { ...scope, author: actor, content: '<@444> test', channel: { send } }
  const slash = { ...command, reply: send }
  function click(customId, user = actor) {
    return bot.interaction({ ...slash, customId, user, isChatInputCommand: () => false,
      isButton: () => true, update: send })
  }
  return { bot, sent, message, slash, click, advance: ms => { time += ms } }
}

test('requires explicit configuration before login', () => {
  assert.throws(() => readConfig({}), /DISCORD_BOT_TOKEN/)
  assert.throws(() => readConfig({ DISCORD_BOT_TOKEN: 'fixture' }), /DISCORD_CLIENT_ID/)
})

test('limits intents and rejects administrator or missing channel permissions', () => {
  assert.deepEqual(intents, [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages])
  const channel = { type: ChannelType.GuildText, permissionsFor: () => new PermissionsBitField(['ViewChannel', 'SendMessages']) }
  assert.doesNotThrow(() => checkChannel(channel, {}))
  for (const flags of [['Administrator'], ['ViewChannel'], ['SendMessages']]) {
    assert.throws(() => checkChannel({ ...channel, permissionsFor: () => new PermissionsBitField(flags) }, {}))
  }
})

test('only explicit mentions from the configured tester trigger a safe reply', async () => {
  const { bot, message, sent } = fixture()
  for (const patch of [{ content: 'hello' }, { content: '<@4444>' }, { author: { id: '999' } },
    { author: { ...actor, bot: true } }, { guildId: null }, { channelId: '999' }, { webhookId: '1' }]) {
    await bot.message({ ...message, ...patch })
  }
  assert.equal(sent.length, 0)
  await bot.message(message)
  await bot.message(message)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].allowedMentions.parse, [])
  assert.ok(!sent[0].content.includes('test'))
})

test('scopes slash command and accepts only one matching button click', async () => {
  const { bot, slash, sent, click } = fixture()
  for (const patch of [{ guildId: 'other' }, { channelId: 'other' }, { user: { id: 'other' } }, { commandName: 'other' }]) {
    await bot.interaction({ ...slash, ...patch })
  }
  assert.equal(sent.length, 0)
  await bot.interaction(slash)
  const id = sent[0].components[0].toJSON().components[0].custom_id
  assert.equal(sent[0].flags, MessageFlags.Ephemeral)
  // Rate-limit: a second /kyron-check within 5 seconds returns an ephemeral wait message.
  await bot.interaction(slash)
  assert.equal(sent.at(-1).content, 'รอ 5 วินาทีก่อนลองอีกครั้ง')
  assert.equal(sent.at(-1).flags, MessageFlags.Ephemeral)
  await click(id, { id: 'other' })
  await click(id + 'x')
  await Promise.all([click(id), click(id)])
  assert.equal(sent.filter(item => item.components?.length === 0).length, 1)
  assert.equal(sent.at(-1).flags, MessageFlags.Ephemeral)
})

test('superseded and expired buttons cannot complete a request', async () => {
  const { bot, slash, sent, click, advance } = fixture()
  await bot.interaction(slash)
  advance(5000)
  await bot.interaction(slash)
  const ids = sent.map(row => row.components[0].toJSON().components[0].custom_id)
  await click(ids[0])
  advance(60000)
  await click(ids[1])
  assert.ok(sent.slice(2).every(item => item.flags === MessageFlags.Ephemeral))
  assert.equal(sent.length, 4)
})
