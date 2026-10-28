import {randomBytes} from 'node:crypto'
import {WebSocketServer, WebSocket} from 'ws'
import {sessionToken} from './accounts.js'
import {createRoomAttempts} from './room-attempts.js'

export function createRoomServer({accounts, iceServers, inviteLifetimeMs = 15 * 60_000, reconnectLifetimeMs = 5 * 60_000}) {
  const rooms = new Map()
  const roomAttempts = createRoomAttempts()
  const wss = new WebSocketServer({noServer: true, maxPayload: 2_000_000})
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

  function newRoom(createdBy, ownerName) {
    let code
    do { code = Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]).join('') } while (rooms.has(code))
    const token = randomBytes(24).toString('base64url')
    const room = {code, createdBy, ownerName, phoneToken: createdBy === 'phone' ? token : null, expertToken: createdBy === 'expert' ? token : null, phone: null, expert: null, approved: false, approvedOnce: false, activated: false, expiresAt: Date.now() + inviteLifetimeMs, lastDisconnectAt: null}
    rooms.set(code, room)
    return room
  }

  const cleanup = setInterval(() => {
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

  function approveRoom(room, resumed = false) {
    room.approved = true
    room.approvedOnce = true
    room.activated = true
    room.lastDisconnectAt = null
    const config = {type: 'approved', iceServers: iceServers(), resumed}
    send(room.phone, config); send(room.expert, config)
  }

  function send(ws, message) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
  }

  function peerOf(ws) {
    const room = rooms.get(ws.room)
    return room?.[ws.role === 'phone' ? 'expert' : 'phone']
  }

  function upgrade(req, socket, head) {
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
      ws.address = req.socket.remoteAddress || ''
      wss.emit('connection', ws)
    })
  }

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
    const room = ws.create ? newRoom('expert', ws.user.username)
      : ws.requestedRoom ? resumedRoom : newRoom('phone', ws.user.username)
    if (!room || (!room.activated && Date.now() > room.expiresAt) || (room.activated && !room.approved && room.lastDisconnectAt && Date.now() - room.lastDisconnectAt > reconnectLifetimeMs)) {
      const invalidCode = !resumedRoom || (!resumedRoom.activated && Date.now() > resumedRoom.expiresAt) || (resumedRoom.activated && !resumedRoom.approved && resumedRoom.lastDisconnectAt && Date.now() - resumedRoom.lastDisconnectAt > reconnectLifetimeMs)
      const locked = invalidCode && roomAttempts.fail(ws.address)
      send(ws, {type: 'error', message: locked ? '尝试次数太多，请稍后再试' : '房间不存在或邀请已过期'})
      ws.close()
      return
    }
    if (room?.[`${ws.role}Token`] && ws.requestedRoom && room[`${ws.role}Token`] !== ws.ownerToken) {
      send(ws, {type: 'error', message: '该邀请只能由创建者继续使用'})
      ws.close()
      return
    }
    const previous = room[ws.role]
    const sameParticipant = ws.ownerToken && room[`${ws.role}Token`] === ws.ownerToken
    if (previous?.readyState === WebSocket.OPEN && !sameParticipant) {
      send(ws, {type: 'error', message: '此房间的该角色已经在线'})
      ws.close()
      return
    }
    ws.room = room.code
    if (ws.requestedRoom) roomAttempts.reset(ws.address)
    room[ws.role] = ws
    // A broken network can leave the old TCP connection looking open on the server.
    // Bind the replacement first so the old close callback cannot erase it.
    if (previous && previous !== ws) previous.terminate()
    const tokenKey = `${ws.role}Token`
    if (!room[tokenKey]) room[tokenKey] = randomBytes(24).toString('base64url')
    room.approved = false
    send(ws, {type: 'joined', room: room.code, token: room[tokenKey], createdBy: room.createdBy, pending: true, peerOnline: !!peerOf(ws), reconnectWindowMs: reconnectLifetimeMs})
    if (room.createdBy === 'phone' && ws.role === 'expert') send(ws, {type: 'invitation', name: room.ownerName})
    if (room.phone?.readyState === WebSocket.OPEN && room.expert?.readyState === WebSocket.OPEN) {
      if (room.approvedOnce) approveRoom(room, true)
      else {
        send(room.phone, {type: 'join-request', name: room.ownerName})
        send(room.expert, {type: 'peer-arrived'})
      }
    }
    ws.on('message', data => {
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (rooms.get(room.code) !== room || room[ws.role] !== ws) return
      if (msg.type === 'ping') return send(ws, {type: 'pong'})
      if (msg.type === 'approve' && ws.role === 'phone' && room.expert?.readyState === WebSocket.OPEN) {
        approveRoom(room)
        return
      }
      if (msg.type === 'reject' && ws.role === 'phone') {
        room.approved = false; room.approvedOnce = false
        if (room.createdBy === 'phone') room.expertToken = null
        send(room.expert, {type: 'rejected'})
        room.expert?.close()
        return
      }
      if (msg.type === 'end-room' && ws.role === 'phone') {
        send(room.phone, {type: 'ended', reason: '求助者已结束会话'})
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
      current.lastDisconnectAt ||= Date.now()
      send(peerOf(ws), {type: 'peer-left', reconnectUntil: current.lastDisconnectAt + reconnectLifetimeMs})
    })
  })

  return {rooms, upgrade, close() { clearInterval(cleanup); for (const client of wss.clients) client.terminate(); wss.close() }}
}
