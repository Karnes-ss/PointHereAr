import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {WebSocketServer, WebSocket} from 'ws'
import next from 'next'
import {AccountError, createAccounts, sessionCookie, sessionToken} from './server/accounts.js'
import {createRoomAttempts} from './server/room-attempts.js'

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
const rooms = new Map()
const roomAttempts = createRoomAttempts()
const wss = new WebSocketServer({noServer: true, maxPayload: 2_000_000})
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const inviteLifetimeMs = 15 * 60_000
const reconnectLifetimeMs = 5 * 60_000

function newRoom(createdBy, ownerName) {
  let code
  do { code = Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]).join('') } while (rooms.has(code))
  const token = randomBytes(24).toString('base64url')
  const room = {code, createdBy, ownerName, phoneToken: createdBy === 'phone' ? token : null, expertToken: createdBy === 'expert' ? token : null, phone: null, expert: null, approved: false, activated: false, expiresAt: Date.now() + inviteLifetimeMs, lastDisconnectAt: null}
  rooms.set(code, room)
  return room
}

function iceServers() {
  const servers = [{urls: stunUrls.length ? stunUrls : ['stun:stun.l.google.com:19302']}]
  if (turnUrls.length) {
    servers.push({urls: turnUrls, username: turnUsername, credential: turnCredential})
  }
  return servers
}

setInterval(() => {
  const now = Date.now()
  roomAttempts.prune()
  for (const [code, room] of rooms) {
    if ((!room.activated && now > room.expiresAt) || (room.activated && !room.approved && room.lastDisconnectAt && now - room.lastDisconnectAt > reconnectLifetimeMs)) {
      send(room.phone, {type: 'ended', reason: '房间已过期'})
      send(room.expert, {type: 'ended', reason: '房间已过期'})
      room.phone?.close(); room.expert?.close()
      rooms.delete(code)
    }
  }
}, 30_000).unref()

function send(ws, message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
}

function peerOf(ws) {
  const room = rooms.get(ws.room)
  return room?.[ws.role === 'phone' ? 'expert' : 'phone']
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

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost')
  const room = url.searchParams.get('room')?.toUpperCase()
  const role = url.searchParams.get('role')
  const create = role === 'expert' && url.searchParams.get('create') === '1'
  if (url.pathname !== '/ws') return // Next.js handles its own development WebSocket.
  if (!['phone', 'expert'].includes(role) || (role === 'expert' && !create && !/^[A-Z2-9]{6}$/.test(room || ''))) {
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, ws => {
    ws.role = role
    ws.create = create
    ws.requestedRoom = room
    ws.ownerToken = url.searchParams.get('token')
    ws.user = accounts.userFor(sessionToken(req.headers.cookie))
    ws.address = clientAddress(req)
    wss.emit('connection', ws)
  })
})

wss.on('connection', ws => {
  if (roomAttempts.blocked(ws.address)) {
    send(ws, {type: 'error', message: '尝试次数太多，请稍后再试'})
    ws.close()
    return
  }
  // Only room initiators need an account; invited participants join without one.
  if ((ws.create || (ws.role === 'phone' && !ws.requestedRoom)) && !ws.user) {
    send(ws, {type: 'error', message: '请先登录'})
    ws.close()
    return
  }
  const resumedRoom = rooms.get(ws.requestedRoom)
  const room = ws.role === 'phone'
    ? (ws.requestedRoom
      ? (ws.ownerToken && resumedRoom?.phoneToken === ws.ownerToken ? resumedRoom
        : resumedRoom?.createdBy === 'expert' && !resumedRoom.phoneToken ? resumedRoom : null)
      : newRoom('phone', ws.user.username))
    : ws.create ? newRoom('expert', ws.user.username) : resumedRoom
  if (ws.role === 'expert' && room?.createdBy === 'expert' && !ws.create && room.expertToken !== ws.ownerToken) {
    send(ws, {type: 'error', message: '该邀请只能由创建者继续使用'})
    ws.close()
    return
  }
  if (!room || (!room.activated && Date.now() > room.expiresAt) || (room.activated && !room.approved && room.lastDisconnectAt && Date.now() - room.lastDisconnectAt > reconnectLifetimeMs)) {
    const invalidCode = !resumedRoom || (!resumedRoom.activated && Date.now() > resumedRoom.expiresAt) || (resumedRoom.activated && !resumedRoom.approved && resumedRoom.lastDisconnectAt && Date.now() - resumedRoom.lastDisconnectAt > reconnectLifetimeMs)
    const locked = invalidCode && roomAttempts.fail(ws.address)
    send(ws, {type: 'error', message: locked ? '尝试次数太多，请稍后再试' : '房间不存在或邀请已过期'})
    ws.close()
    return
  }
  if (room[ws.role]?.readyState === WebSocket.OPEN) {
    send(ws, {type: 'error', message: '此房间的该角色已经在线'})
    ws.close()
    return
  }
  ws.room = room.code
  if (ws.requestedRoom) roomAttempts.reset(ws.address)
  room[ws.role] = ws
  if (ws.role === 'phone') {
    if (!room.phoneToken) room.phoneToken = randomBytes(24).toString('base64url')
    room.approved = false
    send(ws, {type: 'joined', room: room.code, token: room.phoneToken, createdBy: room.createdBy, peerOnline: !!room.expert})
    if (room.expert) {
      send(ws, {type: 'join-request', name: room.ownerName})
      send(room.expert, {type: 'peer-arrived'})
    }
  } else {
    room.approved = false
    send(ws, {type: 'joined', room: room.code, pending: true, token: room.createdBy === 'expert' ? room.expertToken : undefined})
    send(room.phone, {type: 'join-request', name: room.ownerName})
    if (room.createdBy === 'phone') send(ws, {type: 'invitation', name: room.ownerName})
  }
  ws.on('message', data => {
    let msg
    try { msg = JSON.parse(data.toString()) } catch { return }
    if (msg.type === 'approve' && ws.role === 'phone' && room.expert?.readyState === WebSocket.OPEN) {
      room.approved = true
      room.activated = true
      room.lastDisconnectAt = null
      const config = {type: 'approved', iceServers: iceServers()}
      send(room.phone, config); send(room.expert, config)
      return
    }
    if (msg.type === 'reject' && ws.role === 'phone') {
      room.approved = false
      send(room.expert, {type: 'rejected'})
      room.expert?.close()
      return
    }
    if (msg.type === 'end-room' && ws.role === 'phone') {
      send(room.expert, {type: 'ended', reason: '求助者已结束会话'})
      room.expert?.close(); ws.close()
      rooms.delete(room.code)
      return
    }
    if (!room.approved) return
    const allowed = ['signal', 'freeze-request', 'freeze-result', 'frozen-frame', 'fallback-frame', 'annotate', 'draw-stroke', 'undo', 'annotation-result', 'clear', 'status']
    if (msg.type === 'media-ready' && ws.role === 'expert') return send(room.phone, {type: 'media-ready'})
    if (!allowed.includes(msg.type)) return
    if (msg.type === 'frozen-frame' && (ws.role !== 'phone' || typeof msg.image !== 'string' || !msg.image.startsWith('data:image/jpeg;base64,'))) return
    if (msg.type === 'fallback-frame' && (ws.role !== 'phone' || typeof msg.image !== 'string' || !msg.image.startsWith('data:image/jpeg;base64,'))) return
    if (msg.type === 'freeze-request' && ws.role !== 'expert') return
    if (msg.type === 'freeze-result' && ws.role !== 'phone') return
    if (['annotate', 'draw-stroke', 'undo'].includes(msg.type) && ws.role !== 'expert') return
    if (msg.type === 'draw-stroke' && (!Array.isArray(msg.points) || msg.points.length > 120)) return
    if (msg.type === 'annotation-result' && ws.role !== 'phone') return
    send(peerOf(ws), msg)
  })
  ws.on('close', () => {
    const current = rooms.get(room.code)
    if (!current || current[ws.role] !== ws) return
    current[ws.role] = null
    current.approved = false
    current.lastDisconnectAt = Date.now()
    send(peerOf(ws), {type: 'peer-left'})
  })
})

server.listen(port, host, () => console.log(`Demo: http://localhost:${port}`))
