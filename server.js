import {createServer} from 'node:http'
import next from 'next'
import {AccountError, createAccounts, sessionCookie, sessionToken} from './server/accounts.js'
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

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers})
  res.end(JSON.stringify(body))
}

// JSON only: a cross-site form cannot send application/json without a preflight, which together with SameSite=Lax blocks CSRF
async function readJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new AccountError(415, '请求格式不对')
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 4096) throw new AccountError(413, '请求内容太长')
  }
  try { return JSON.parse(body || '{}') } catch { throw new AccountError(400, '请求格式不对') }
}

const secureRequest = req => req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https'
const clientAddress = req => req.socket.remoteAddress || ''

async function handleAccountApi(req, res, pathname) {
  try {
    if (pathname === '/api/me' && req.method === 'GET') {
      const user = accounts.userFor(sessionToken(req.headers.cookie))
      return sendJson(res, 200, {user: user && {username: user.username}})
    }
    if (req.method !== 'POST') return sendJson(res, 405, {error: '不支持这个请求方式'})
    if (pathname === '/api/logout') {
      accounts.logout(sessionToken(req.headers.cookie))
      return sendJson(res, 200, {ok: true}, {'Set-Cookie': sessionCookie(null, secureRequest(req))})
    }
    const {username, password} = await readJson(req)
    const result = pathname === '/api/register'
      ? await accounts.register(username, password)
      : await accounts.login(username, password, clientAddress(req))
    return sendJson(res, pathname === '/api/register' ? 201 : 200, {user: result.user}, {'Set-Cookie': sessionCookie(result.token, secureRequest(req))})
  } catch (error) {
    if (error instanceof AccountError) return sendJson(res, error.status, {error: error.message})
    console.error(error)
    return sendJson(res, 500, {error: '服务器出了点问题，请稍后再试'})
  }
}

const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname
  if (pathname === '/api/share-origin') return sendJson(res, 200, {origin: publicOrigin})
  if (['/api/register', '/api/login', '/api/logout', '/api/me'].includes(pathname)) return handleAccountApi(req, res, pathname)
  return handlePage(req, res)
})

const roomServer = createRoomServer({accounts, iceServers})
server.on('upgrade', roomServer.upgrade)

server.listen(port, host, () => console.log(`Demo: http://localhost:${port}`))
