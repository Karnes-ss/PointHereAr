import {createServer} from 'node:http'
import next from 'next'
import {createAccounts} from './server/accounts.js'
import {createApiHandler} from './server/api.js'
import {createRoomServer} from './server/rooms.js'

const port = Number(process.env.PORT || 5173)
const host = process.env.HOST || '127.0.0.1'
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535 的整数')
const parseUrls = value => value?.split(',').map(item => item.trim()).filter(Boolean) || []
const stunUrls = parseUrls(process.env.STUN_URLS)
const turnUrls = parseUrls(process.env.TURN_URLS)
const turnUsername = process.env.TURN_USERNAME || ''
const turnCredential = process.env.TURN_CREDENTIAL || ''
const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim()
if (publicBaseUrl && new URL(publicBaseUrl).protocol !== 'https:') throw new Error('PUBLIC_BASE_URL 必须是 HTTPS 地址')
const publicOrigin = publicBaseUrl ? new URL(publicBaseUrl).origin : null
if ((turnUrls.length || turnUsername || turnCredential) && (!turnUrls.length || !turnUsername || !turnCredential)) {
  throw new Error('配置 TURN 时必须同时设置 TURN_URLS、TURN_USERNAME、TURN_CREDENTIAL')
}
if (turnUrls.some(url => !/^turns?:/i.test(url))) throw new Error('TURN_URLS 只能包含 turn: 或 turns: 地址')
const production = process.env.NODE_ENV === 'production'
const web = next({dev: !production, dir: import.meta.dirname, hostname: host, port})
const accounts = createAccounts(process.env.DATABASE_FILE || `${import.meta.dirname}/data/pointhere.db`)
await web.prepare()
const handlePage = web.getRequestHandler()
function iceServers() {
  const servers = [{urls: stunUrls.length ? stunUrls : ['stun:stun.l.google.com:19302']}]
  if (turnUrls.length) {
    servers.push({urls: turnUrls, username: turnUsername, credential: turnCredential})
  }
  return servers
}

const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname
  if (pathname.startsWith('/api/')) return handleApi(req, res, pathname)
  return handlePage(req, res)
})

const roomServer = createRoomServer({accounts, iceServers, publicOrigin,
  inviteLifetimeMs: Number(process.env.INVITE_LIFETIME_MS) || undefined})
const handleApi = createApiHandler({accounts, roomServer, publicOrigin})
server.on('upgrade', roomServer.upgrade)

server.listen(port, host, () => console.log(`Demo: http://localhost:${port}`))
