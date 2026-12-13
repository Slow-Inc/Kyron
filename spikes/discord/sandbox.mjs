import { randomUUID } from 'node:crypto'
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, GatewayIntentBits, MessageFlags,
} from 'discord.js'

export const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages]
export const commandName = 'kyron-check'
export const description = 'ตรวจการเชื่อมต่อ KYRON ในห้องทดสอบ'

export function readConfig(env) {
  if (!env.DISCORD_BOT_TOKEN?.trim()) throw new Error('Missing DISCORD_BOT_TOKEN')
  function id(key) {
    if (!/^[1-9]\d{16,19}$/.test(env[key])) throw new Error('Missing or invalid ' + key)
    return env[key]
  }
  return {
    token: env.DISCORD_BOT_TOKEN.trim(), botId: id('DISCORD_CLIENT_ID'),
    guildId: id('DISCORD_GUILD_ID'), channelId: id('DISCORD_CHANNEL_ID'), actorId: id('DISCORD_TEST_USER_ID'),
  }
}

export function checkChannel(channel, member) {
  if (channel?.type !== ChannelType.GuildText || !member) throw new Error('Expected a guild text channel and bot member')
  const permissions = channel.permissionsFor(member)
  if (!permissions || permissions.has('Administrator') || !permissions.has(['ViewChannel', 'SendMessages'])) {
    throw new Error('Require ViewChannel and SendMessages without Administrator')
  }
}

export function createSandbox(scope, now = Date.now) {
  let pending
  let nextMention = 0
  let nextCommand = 0
  const allowedMentions = { parse: [] }
  const privateReply = { flags: MessageFlags.Ephemeral, allowedMentions }
  const mention = new RegExp('<@!?' + scope.botId + '>')
  function matches(event, user) {
    return event.guildId === scope.guildId && event.channelId === scope.channelId &&
      user.id === scope.actorId && !user.bot
  }
  return {
    async message(event) {
      if (!matches(event, event.author) || event.webhookId || !mention.test(event.content) || now() < nextMention) return
      nextMention = now() + 5000
      await event.channel.send({ content: 'KYRON ได้รับการเรียกแล้ว ลองใช้ /kyron-check เพื่อตรวจปุ่ม', allowedMentions })
    },
    async interaction(event) {
      if (!matches(event, event.user)) return
      if (event.isChatInputCommand() && event.commandName === commandName) {
        if (now() < nextCommand) return event.reply({ ...privateReply, content: 'รอ 5 วินาทีก่อนลองอีกครั้ง' })
        nextCommand = now() + 5000
        const id = 'kyron:check:v1:' + randomUUID()
        const button = new ButtonBuilder().setCustomId(id).setLabel('ยืนยันการทดสอบ').setStyle(ButtonStyle.Primary)
        pending = { id, expires: now() + 60000 }
        return event.reply({
          ...privateReply, content: 'กดยืนยันภายใน 60 วินาที', components: [new ActionRowBuilder().addComponents(button)],
        })
      }
      if (!event.isButton() || !event.customId.startsWith('kyron:check:')) return
      if (pending?.id !== event.customId || now() >= pending.expires) {
        return event.reply({ ...privateReply, content: 'ปุ่มนี้ใช้ไม่ได้แล้ว เรียก /kyron-check อีกครั้ง' })
      }
      pending = undefined
      return event.update({ content: 'KYRON รับการยืนยันแล้ว', components: [], allowedMentions })
    },
  }
}
