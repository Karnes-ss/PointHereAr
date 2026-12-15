import {createServer} from 'node:http'
import next from 'next'
import {createAccounts} from './server/accounts.js'
import {createApiHandler} from './server/api.js'
import {createRoomServer} from './server/rooms.js'
import {createIceServers} from './server/ice-servers.js'
import {message} from './scripts/messages.mjs'

const port = Number(process.env.PORT || 5173)
const mobile = process.argv.includes('--mobile')
const lan = process.argv.includes('--lan')
const host = mobile || lan ? '127.0.0.1' : process.env.HOST || '127.0.0.1'
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(message('portInvalid'))
const server = createServer()
let local
if (lan) {
  const {prepareLan} = await import('./scripts/dev-lan.mjs')
  local = prepareLan(port)
  process.env.PUBLIC_BASE_URL = local.origin
  process.env.NODE_ENV = 'development'
  process.env.TRUST_PROXY = ''
} else if (!mobile && process.env.NODE_ENV !== 'production' &&
  /^https:\/\/[\w.-]+\.(trycloudflare\.com|lhr\.life)\/?$/i.test(process.env.PUBLIC_BASE_URL?.trim())) {
  console.warn(message('ignoreTunnel'))
  process.env.PUBLIC_BASE_URL = ''
}
const starting = (_, res) => res.writeHead(503, {'Retry-After': '2'}).end('Starting…')
if (mobile) {
  server.on('request', starting)
  const {startMobile} = await import('./scripts/dev-mobile.mjs')
  try {
    process.env.PUBLIC_BASE_URL = await startMobile(server, port)
    process.env.NODE_ENV = 'development'
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim()
if (publicBaseUrl && new URL(publicBaseUrl).protocol !== 'https:') throw new Error(message('httpsRequired'))
const publicOrigin = publicBaseUrl ? new URL(publicBaseUrl).origin : null
const iceServers = lan ? () => [] : createIceServers()
const production = process.env.NODE_ENV === 'production'
// Bind HMR to the shared server even when the first request uses LAN HTTPS.
const web = next({dev: !production, dir: import.meta.dirname, hostname: host, port, httpServer: server})
const accounts = createAccounts(process.env.DATABASE_FILE || `${import.meta.dirname}/data/pointhere.db`)
await web.prepare()
const handlePage = web.getRequestHandler()

server.off('request', starting)
async function handleRequest(req, res) {
  const pathname = new URL(req.url, 'http://localhost').pathname
  if (local && pathname === '/mobile-setup' && !req.socket.encrypted) return local.setup(res)
  if (pathname.startsWith('/api/')) return handleApi(req, res, pathname)
  return handlePage(req, res)
}
server.on('request', handleRequest)

const roomServer = createRoomServer({accounts, iceServers, publicOrigin,
  inviteLifetimeMs: Number(process.env.INVITE_LIFETIME_MS) || undefined})
const handleApi = createApiHandler({accounts, roomServer, publicOrigin})
server.on('upgrade', roomServer.upgrade)

if (local) {
  await local.listen(server, handleRequest)
} else if (mobile) {
  console.log(message('desktopReady', {port}))
  const {checkMobile} = await import('./scripts/dev-mobile.mjs')
  await checkMobile(publicOrigin)
} else server.listen(port, host, () => console.log(`Demo: http://localhost:${port}`))
