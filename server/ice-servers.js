// TURN_SECRET enables temporary coturn credentials.
import {createHmac} from 'node:crypto'

const parseUrls = value => value?.split(',').map(item => item.trim()).filter(Boolean) || []

export function createIceServers(env = process.env, now = Date.now) {
  const stunUrls = parseUrls(env.STUN_URLS)
  const turnUrls = parseUrls(env.TURN_URLS)
  const username = env.TURN_USERNAME || '', credential = env.TURN_CREDENTIAL || '', secret = env.TURN_SECRET || ''
  const ttl = Number(env.TURN_TTL || 86_400)
  if (turnUrls.some(url => !/^turns?:/i.test(url))) throw new Error('TURN_URLS accepts only turn: or turns: URLs')
  if (secret && (username || credential)) throw new Error('TURN_SECRET cannot be combined with TURN_USERNAME or TURN_CREDENTIAL')
  if (secret ? !turnUrls.length : (turnUrls.length || username || credential) && (!turnUrls.length || !username || !credential)) {
    throw new Error('Set TURN_URLS and either TURN_SECRET or both TURN_USERNAME and TURN_CREDENTIAL')
  }
  // Allocations refresh with the same login, so it must outlast the longest call
  if (!Number.isSafeInteger(ttl) || ttl < 60) throw new Error('TURN_TTL must be an integer of at least 60 seconds')
  return function iceServers(label = 'guest') {
    const servers = [{urls: stunUrls.length ? stunUrls : ['stun:stun.l.google.com:19302']}]
    if (!turnUrls.length) return servers
    if (!secret) return [...servers, {urls: turnUrls, username, credential}]
    const name = `${Math.floor(now() / 1000) + ttl}:${label}`
    return [...servers, {urls: turnUrls, username: name, credential: createHmac('sha1', secret).update(name).digest('base64')}]
  }
}
