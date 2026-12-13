// One round can only move forward. A reconnect always needs a new consent notice.
export function createRound({ host, members, encrypted, subscribe, now = () => performance.now(), onStop }) {
  const ids = members()
  if (new Set(ids).size !== 2 || ids.length !== 2 || !ids.includes(host)) {
    throw new Error('Expected the configured host and one other tester')
  }
  const approvals = new Set()
  const tracks = ids.map(() => ({ packets: 0, first: null, last: null, gaps: [] }))
  const bins = [new Set(), new Set()]
  const streams = []
  let phase = 'waiting'
  let deadline = now() + 60000
  let start
  let report

  function stop(reason) {
    if (phase === 'stopped') return report
    phase = 'stopped'
    approvals.clear()
    for (const stream of streams) stream.destroy()
    report = {
      reason, durationMs: start === undefined ? 0 : Math.floor(now() - start),
      tracks, overlapBins: [...bins[0]].filter(bin => bins[1].has(bin)).length,
    }
    onStop?.(report)
    return report
  }

  function check() {
    if (phase === 'stopped') return false
    const current = members()
    if (now() >= deadline) stop('timeout')
    else if (current?.length !== 2 || !ids.every(id => current.includes(id))) stop('membership')
    else if (phase === 'receiving' && !encrypted()) stop('encryption')
    return phase !== 'stopped'
  }

  function consent(id) {
    if (!check() || phase !== 'waiting' || !ids.includes(id)) return false
    approvals.add(id)
    if (approvals.size === 2) {
      phase = 'connecting'
      deadline = now() + 20000
    }
    return true
  }

  function ready() {
    if (!check() || phase !== 'connecting' || !encrypted()) return false
    start = now()
    deadline = start + 60000
    phase = 'receiving'
    try {
      ids.forEach((id, index) => {
        const stream = subscribe(id)
        streams.push(stream)
        stream.once('error', () => stop('stream-error'))
        stream.once('close', () => stop('stream-closed'))
        stream.on('data', () => {
          if (!check()) return
          const ms = Math.floor(now() - start)
          const track = tracks[index]
          if (track.last !== null && ms - track.last >= 250) track.gaps.push([track.last, ms])
          track.first ??= ms
          track.last = ms
          track.packets++
          bins[index].add(Math.floor(ms / 100))
        })
      })
    } catch {
      stop('subscribe-error')
      return false
    }
    return true
  }

  return { get phase() { return phase }, consent, check, ready, stop }
}
