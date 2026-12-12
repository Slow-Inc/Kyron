export async function runPrompt(client, text, signal = AbortSignal.timeout(45000)) {
  signal.throwIfAborted()
  const { data: session } = await client.session.create({
    title: 'P0-01', permission: [{ permission: '*', pattern: '*', action: 'deny' }],
  }, { signal })
  const sessionID = session.id
  try {
    const { data } = await client.session.prompt({
      sessionID, parts: [{ type: 'text', text }],
    }, { signal })
    signal.throwIfAborted()
    if (data.info.error) throw new Error(data.info.error.name, { cause: data.info.error })
    return data.parts.filter(part => part.type === 'text').map(part => part.text).join('')
  } catch (error) {
    if (!signal.aborted) throw error
    const { data: aborted } = await client.session.abort({ sessionID }, { signal: AbortSignal.timeout(3000) })
    if (!aborted) throw new Error('OpenCode did not acknowledge cancellation')
    throw signal.reason
  } finally {
    await client.session.delete({ sessionID }, { signal: AbortSignal.timeout(3000) })
  }
}
