import { randomUUID } from 'node:crypto'
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, Events, GatewayIntentBits, MessageFlags,
} from 'discord.js'
import { joinVoiceChannel, VoiceConnectionStatus as Status } from '@discordjs/voice'
import { checkChannel, readConfig } from '../discord/sandbox.mjs'
import { createRound } from './round.mjs'

export async function run(client, scope, join = joinVoiceChannel, log = console.log) {
  const guild = client.guilds.cache.get(scope.guildId)
  if (!guild || client.user.id !== scope.botId) throw new Error('Wrong application or guild')
  const text = guild.channels.cache.get(scope.channelId)
  checkChannel(text, guild.members.me)
  const rooms = guild.channels.cache.filter(c => c.type === ChannelType.GuildVoice &&
    (process.env.DISCORD_VOICE_CHANNEL_ID ? c.id === process.env.DISCORD_VOICE_CHANNEL_ID : c.name === 'meeting-test'))
  const room = rooms.first()
  if (rooms.size !== 1 || !room.permissionsFor(guild.members.me)?.has(['ViewChannel', 'Connect']) ||
      guild.members.me.voice.channelId) throw new Error('Check voice channel or permissions')

  function members() {
    if (!client.isReady() || !guild.available) return null
    const states = guild.voiceStates.cache.filter(v => v.channelId === room.id && v.id !== scope.botId)
    if (states.some(v => !v.member || v.member.user.bot || !text.permissionsFor(v.member)?.has('ViewChannel'))) return null
    return [...states.keys()]
  }
  const people = members()
  if (people?.length !== 2 || !people.includes(scope.actorId)) throw new Error('Two testers including host required')
  const id = randomUUID()
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(id + ':yes').setLabel('ยินยอม').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(id + ':stop').setLabel('ปฏิเสธ / หยุด').setStyle(ButtonStyle.Danger),
  )
  let connection, notice, timer, ack
  function interrupt() { stop('manual') }
  const round = createRound({
    host: scope.actorId, members,
    encrypted: () => Boolean(connection?.voicePrivacyCode) && guild.members.me?.voice.channelId === room.id,
    subscribe: user => connection.receiver.subscribe(user),
    onStop(report) {
      clearInterval(timer)
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
      if (connection && connection.state.status !== Status.Destroyed) connection.destroy()
      log(JSON.stringify({ round: id, ...report }))
      void (async () => {
        try {
          await ack
          await notice?.edit({ content: 'จบรอบทดสอบเสียงแล้ว ไม่มีการเก็บไฟล์เสียง', components: [] })
        } finally {
          await client.destroy()
        }
      })().catch(() => console.error('Notice cleanup failed'))
    },
  })
  function stop(reason) { round.stop(reason) }
  function connect() {
    if (!round.check() || round.phase !== 'connecting' || connection) return
    connection = join({
      guildId: guild.id, channelId: room.id, adapterCreator: guild.voiceAdapterCreator,
      selfMute: true, selfDeaf: false, daveEncryption: true,
    })
    connection.on('error', () => stop('connection-error'))
    connection.on('stateChange', (old, next) => {
      if (next.status === Status.Disconnected || next.status === Status.Destroyed ||
          (old.status === Status.Ready && next.status !== Status.Ready)) stop('disconnected')
    })
  }

  client.on(Events.VoiceStateUpdate, (before, after) => {
    if (after.guild.id !== guild.id || before.channelId === after.channelId) return
    if (after.id === scope.botId) {
      if (after.channelId !== room.id || !connection) stop('bot-moved')
    } else if (before.channelId === room.id || after.channelId === room.id) stop('membership')
  })
  for (const event of [Events.ShardDisconnect, Events.ShardReconnecting, Events.Error]) {
    client.once(event, () => stop('gateway'))
  }
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  client.on(Events.InteractionCreate, async i => {
    if (!i.isButton() || i.guildId !== guild.id || i.channelId !== text.id ||
        i.message.id !== notice?.id || !people.includes(i.user.id) || i.user.bot) return
    try {
      if (i.customId === id + ':stop') {
        ack = i.deferUpdate().catch(() => {})
        stop('withdrawn')
        return
      }
      if (i.customId !== id + ':yes') return
      if (!round.consent(i.user.id)) return await i.deferUpdate()
      await i.reply({ content: 'รับความยินยอมสำหรับรอบนี้แล้ว', flags: MessageFlags.Ephemeral })
      if (round.phase === 'connecting' && !connection) {
        await notice.edit({ content: 'ทั้งสองคนยินยอมแล้ว กำลังเชื่อมต่อเพื่อรับเสียงไม่เกิน 60 วินาที กดหยุดได้ตลอด' })
        connect()
      }
    } catch { stop('interaction-error') }
  })
  notice = await text.send({
    content: 'ทดสอบรับเสียง Discord DAVE ใน <#' + room.id + '> เมื่อทั้งสองคนยินยอมภายใน 60 วินาที ' +
      'บอตจะรับเสียงสูงสุด 60 วินาที ไม่บันทึกหรือส่งต่อเสียง ไม่ถอดข้อความ ' +
      'ผู้ดูแลการทดสอบเห็นเฉพาะจำนวนแพ็กเก็ตและช่วงเวลาในคอนโซลเครื่องทดสอบ ไม่มีไฟล์รายงาน ' +
      'กดปฏิเสธ / หยุด หรือออกจากห้องได้ตลอด',
    components: [buttons],
  })
  if (round.phase === 'stopped') return
  log('Waiting for consent')
  timer = setInterval(() => {
    try {
      if (!round.check()) return
      if (round.phase === 'connecting' && round.ready()) log('DAVE ready, counting Opus packets')
    } catch { stop('check-failed') }
  }, 100)
}

if (import.meta.main) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    allowedMentions: { parse: [] },
  })
  const { token, ...scope } = readConfig(process.env)
  async function failed() {
    console.error('Voice setup failed. Check application, room, tester presence and permissions.')
    process.exitCode = 1
    await client.destroy()
  }
  client.once(Events.ClientReady, () => run(client, scope).catch(failed))
  await client.login(token).catch(failed)
}
