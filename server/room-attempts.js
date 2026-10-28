// Per-address room-code guesses. Injectable time keeps expiry tests independent of wall time.
export function createRoomAttempts(now = Date.now) {
  const attempts = new Map()
  const lifetime = 10 * 60_000
  function current(address) {
    const entry = attempts.get(address)
    if (entry && entry.expiresAt <= now()) { attempts.delete(address); return null }
    return entry
  }
  return {
    blocked(address) { return (current(address)?.count || 0) >= 10 },
    fail(address) {
      const entry = current(address) || {count: 0}
      entry.count++
      entry.expiresAt = now() + lifetime
      attempts.set(address, entry)
      return entry.count >= 10
    },
    reset(address) { attempts.delete(address) },
    prune() { for (const address of attempts.keys()) current(address) },
  }
}
