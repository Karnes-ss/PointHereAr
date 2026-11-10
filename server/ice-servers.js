// STUN/TURN settings handed to browsers. With TURN_SECRET, each hand-out carries its own
// time-limited TURN login (coturn's use-auth-secret scheme) instead of one fixed password.
import {createHmac} from 'node:crypto'

const parseUrls = value => value?.split(',').map(item => item.trim()).filter(Boolean) || []

export function createIceServers(env = process.env, now = Date.now) {
  const stunUrls = parseUrls(env.STUN_URLS)
  const turnUrls = parseUrls(env.TURN_URLS)
  const username = env.TURN_USERNAME || '', credential = env.TURN_CREDENTIAL || '', secret = env.TURN_SECRET || ''
  const ttl = Number(env.TURN_TTL || 86_400)
  if (turnUrls.some(url => !/^turns?:/i.test(url))) throw new Error('TURN_URLS 只能包含 turn: 或 turns: 地址')
  if (secret && (username || credential)) throw new Error('TURN_SECRET 与 TURN_USERNAME/TURN_CREDENTIAL 只能二选一')
  if (secret ? !turnUrls.length : (turnUrls.length || username || credential) && (!turnUrls.length || !username || !credential)) {
    throw new Error('配置 TURN 时必须设置 TURN_URLS，并同时设置 TURN_SECRET，或同时设置 TURN_USERNAME、TURN_CREDENTIAL')
  }
  // Allocations refresh with the same login, so it must outlast the longest call
  if (!Number.isSafeInteger(ttl) || ttl < 60) throw new Error('TURN_TTL 必须是不小于 60 的整数（秒）')
  return function iceServers(label = 'guest') {
    const servers = [{urls: stunUrls.length ? stunUrls : ['stun:stun.l.google.com:19302']}]
    if (!turnUrls.length) return servers
    if (!secret) return [...servers, {urls: turnUrls, username, credential}]
    const name = `${Math.floor(now() / 1000) + ttl}:${label}`
    return [...servers, {urls: turnUrls, username: name, credential: createHmac('sha1', secret).update(name).digest('base64')}]
  }
}
