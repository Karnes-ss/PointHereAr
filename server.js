import {createServer} from 'node:http'
import {readFile, stat} from 'node:fs/promises'
import {join, extname, resolve, sep} from 'node:path'
import {randomBytes} from 'node:crypto'
import {WebSocketServer, WebSocket} from 'ws'
import {createServer as createViteServer} from 'vite'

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
const vite = production ? null : await createViteServer({server: {middlewareMode: true}, appType: 'mpa'})
const mime = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm'}
const rooms = new Map()
const wss = new WebSocketServer({noServer: true, maxPayload: 2_000_000})
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const inviteLifetimeMs = 15 * 60_000
const reconnectLifetimeMs = 5 * 60_000

function newRoom(createdBy = 'phone') {
  let code
  do { code = Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]).join('') } while (rooms.has(code))
  const token = randomBytes(24).toString('base64url')
  const room = {code, createdBy, phoneToken: createdBy === 'phone' ? token : null, expertToken: createdBy === 'expert' ? token : null, phone: null, expert: null, approved: false, activated: false, expiresAt: Date.now() + inviteLifetimeMs, lastDisconnectAt: null}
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

const server = createServer(async (req, res) => {
  if (new URL(req.url, 'http://localhost').pathname === '/api/share-origin') {
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'})
    res.end(JSON.stringify({origin: publicOrigin}))
    return
  }
  if (!production) return vite.middlewares(req, res)
  try {
    const url = new URL(req.url, 'http://localhost')
    const name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
    const file = resolve(join(import.meta.dirname, 'dist'), '.' + name)
    const root = resolve(join(import.meta.dirname, 'dist'))
    if (!(file === root || file.startsWith(root + sep))) throw new Error('Invalid path')
    const info = await stat(file)
    if (!info.isFile()) throw new Error('Not a file')
    res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream')
    res.end(await readFile(file))
  } catch {
    res.writeHead(404).end('Not found')
  }
})

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost')
  const room = url.searchParams.get('room')?.toUpperCase()
  const role = url.searchParams.get('role')
  const create = role === 'expert' && url.searchParams.get('create') === '1'
  if (url.pathname !== '/ws' || !['phone', 'expert'].includes(role) || (role === 'expert' && !create && !/^[A-Z2-9]{6}$/.test(room || ''))) {
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, ws => {
    ws.role = role
    ws.create = create
    ws.requestedRoom = room
    ws.ownerToken = url.searchParams.get('token')
    wss.emit('connection', ws)
  })
})

wss.on('connection', ws => {
  const resumedRoom = rooms.get(ws.requestedRoom)
  const room = ws.role === 'phone'
    ? (ws.requestedRoom
      ? (ws.ownerToken && resumedRoom?.phoneToken === ws.ownerToken ? resumedRoom
        : resumedRoom?.createdBy === 'expert' && !resumedRoom.phoneToken ? resumedRoom : null)
      : newRoom())
    : ws.create ? newRoom('expert') : resumedRoom
  if (ws.role === 'expert' && room?.createdBy === 'expert' && !ws.create && room.expertToken !== ws.ownerToken) {
    send(ws, {type: 'error', message: '该邀请只能由创建者继续使用'})
    ws.close()
    return
  }
  if (!room || (!room.activated && Date.now() > room.expiresAt) || (room.activated && !room.approved && room.lastDisconnectAt && Date.now() - room.lastDisconnectAt > reconnectLifetimeMs)) {
    send(ws, {type: 'error', message: '房间不存在或邀请已过期'})
    ws.close()
    return
  }
  if (room[ws.role]?.readyState === WebSocket.OPEN) {
    send(ws, {type: 'error', message: '此房间的该角色已经在线'})
    ws.close()
    return
  }
  ws.room = room.code
  room[ws.role] = ws
  if (ws.role === 'phone') {
    if (!room.phoneToken) room.phoneToken = randomBytes(24).toString('base64url')
    room.approved = false
    send(ws, {type: 'joined', room: room.code, token: room.phoneToken, createdBy: room.createdBy, peerOnline: !!room.expert})
    if (room.expert) {
      send(ws, {type: 'join-request'})
      send(room.expert, {type: 'peer-arrived'})
    }
  } else {
    room.approved = false
    send(ws, {type: 'joined', room: room.code, pending: true, token: room.createdBy === 'expert' ? room.expertToken : undefined})
    send(room.phone, {type: 'join-request'})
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
