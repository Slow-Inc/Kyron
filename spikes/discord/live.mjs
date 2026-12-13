import { Client, Events, ApplicationCommandType } from 'discord.js'
import { checkChannel, commandName, createSandbox, description, intents, readConfig } from './sandbox.mjs'

export async function attachSandbox(client, scope) {
  if (client.user.id !== scope.botId) throw new Error('Unexpected Discord application')
  const guild = client.guilds.cache.get(scope.guildId)
  if (!guild) throw new Error('Sandbox guild unavailable')
  const check = () => checkChannel(guild.channels.cache.get(scope.channelId), guild.members.me)
  check()
  const commands = await guild.commands.fetch()
  const existing = commands.find(cmd => cmd.name === commandName && cmd.type === ApplicationCommandType.ChatInput)
  if (existing && (existing.description !== description || existing.options.length)) {
    throw new Error('Existing command differs. Refusing to replace it.')
  }
  if (!existing) await guild.commands.create({ name: commandName, description })
  const bot = createSandbox(scope)
  function listen(name, handler) {
    client.on(name, async event => {
      if (event.guildId !== scope.guildId || event.channelId !== scope.channelId) return
      try {
        check()
        await handler(event)
      } catch {
        console.error('Sandbox event failed. Check permissions and restart.')
        await client.destroy()
        process.exitCode = 1
      }
    })
  }
  listen(Events.MessageCreate, bot.message)
  listen(Events.InteractionCreate, bot.interaction)
}

async function main() {
  const { token, ...scope } = readConfig(process.env)
  const client = new Client({ intents, allowedMentions: { parse: [] } })
  async function stop() { await client.destroy() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  client.once(Events.ClientReady, async () => {
    try {
      await attachSandbox(client, scope)
      console.log('KYRON sandbox ready. Test mention, /kyron-check and confirmation. Ctrl+C to stop.')
    } catch {
      console.error('Sandbox setup failed. Check application, guild, channel, permissions and command conflicts.')
      process.exitCode = 1
      await stop()
    }
  })
  try {
    await client.login(token)
  } catch {
    await stop()
    throw new Error('Discord login failed')
  }
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
