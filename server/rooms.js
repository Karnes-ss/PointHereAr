import {MSG, ERR, END} from '../src/protocol.js'
import {randomBytes} from 'node:crypto'
import {WebSocketServer, WebSocket} from 'ws'
import {sessionToken} from './accounts.js'
import {createRoomAttempts} from './room-attempts.js'
import {clientAddress, isSecure} from './client-address.js'

export function createRoomServer({accounts, iceServers, inviteLifetimeMs = 15 * 60_000,
  reconnectLifetimeMs = 5 * 60_000, publicOrigin = null,
  maxRoomsPerUser = Number(process.env.MAX_ROOMS_PER_USER || 3)}) {
  if (!Number.isSafeInteger(maxRoomsPerUser) || maxRoomsPerUser < 1) throw new Error('MAX_ROOMS_PER_USER 必须是正整数')
  const rooms = new Map()
  const roomAttempts = createRoomAttempts()
  const wss = new WebSocketServer({noServer: true, maxPayload: 2_000_000})
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

  function newRoom(createdBy, user) {
    let code
    do { code = Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]).join('') } while (rooms.has(code))
    const token = randomBytes(24).toString('base64url')
    const room = {
      code, createdBy, createdById: user.id, ownerName: user.username, createdAt: Date.now(),
      phoneToken: createdBy === 'phone' ? token : null,
      expertToken: createdBy === 'expert' ? token : null,
      phone: null, expert: null, approved: false, approvedOnce: false,
      activated: false, expiresAt: Date.now() + inviteLifetimeMs, lastDisconnectAt: null,
    }
    rooms.set(code, room)
    return room
  }

  function expired(room, now) {
    return !room || (!room.activated && now > room.expiresAt)
      || (room.activated && !room.approved && room.lastDisconnectAt
        && now - room.lastDisconnectAt > reconnectLifetimeMs)
  }

  const cleanup = setInterval(() => {
    const now = Date.now()
    roomAttempts.prune()
    for (const [code, room] of rooms) {
      if (expired(room, now)) {
        send(room.phone, {type: MSG.ENDED, code: END.ROOM_EXPIRED, reason: '房间已过期'})
        send(room.expert, {type: MSG.ENDED, code: END.ROOM_EXPIRED, reason: '房间已过期'})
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
    const config = {type: MSG.APPROVED, iceServers: iceServers(), resumed}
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
    if (req.headers.origin !== undefined) {
      let sameOrigin
      try { sameOrigin = new URL(`${isSecure(req) ? 'https' : 'http'}://${req.headers.host}`).origin }
      catch { sameOrigin = null }
      if (req.headers.origin !== sameOrigin && req.headers.origin !== publicOrigin) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
    }
    const user = accounts.userFor(sessionToken(req.headers.cookie))
    if (user?.mustChangePassword) {
      const body = JSON.stringify({code: ERR.PASSWORD_CHANGE_REQUIRED, error: '请先设置新密码'})
      const headers = ['HTTP/1.1 403 Forbidden', 'Content-Type: application/json; charset=utf-8',
        'Cache-Control: no-store', `Content-Length: ${Buffer.byteLength(body)}`, 'Connection: close', '', ''].join('\r\n')
      socket.end(headers + body)
      return
    }
    if (!['phone', 'expert'].includes(role) || (role === 'expert' && !create && !/^[A-Z2-9]{6}$/.test(room || ''))) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.role = role
      ws.create = create
      ws.requestedRoom = room
      ws.ownerToken = url.searchParams.get('token')
      ws.user = user
      ws.address = clientAddress(req)
      wss.emit('connection', ws)
    })
  }

  wss.on('connection', ws => {
    if (roomAttempts.blocked(ws.address)) {
      send(ws, {type: MSG.ERROR, code: ERR.TOO_MANY_ATTEMPTS, message: '尝试次数太多，请稍后再试'})
      ws.close()
      return
    }
    // Only room initiators need an account; invited participants join without one.
    if ((ws.create || (ws.role === 'phone' && !ws.requestedRoom)) && !ws.user) {
      send(ws, {type: MSG.ERROR, code: ERR.LOGIN_REQUIRED, message: '请先登录'})
      ws.close()
      return
    }
    const creating = ws.create || (ws.role === 'phone' && !ws.requestedRoom)
    if (creating) {
      const now = Date.now()
      const count = [...rooms.values()].filter(room => room.createdById === ws.user.id && !expired(room, now)).length
      if (count >= maxRoomsPerUser) {
        send(ws, {type: MSG.ERROR, code: ERR.ROOM_LIMIT,
          message: `你已经开了 ${maxRoomsPerUser} 个房间，请先结束不用的房间再创建`})
        ws.close()
        return
      }
    }
    const resumedRoom = rooms.get(ws.requestedRoom)
    const room = ws.create ? newRoom('expert', ws.user)
      : ws.requestedRoom ? resumedRoom : newRoom('phone', ws.user)
    const now = Date.now()
    if (expired(room, now)) {
      const invalidCode = expired(resumedRoom, now)
      const locked = invalidCode && roomAttempts.fail(ws.address)
      send(ws, {
        type: MSG.ERROR, code: locked ? ERR.TOO_MANY_ATTEMPTS : ERR.ROOM_NOT_FOUND,
        message: locked ? '尝试次数太多，请稍后再试' : '房间不存在或邀请已过期',
      })
      ws.close()
      return
    }
    if (room?.[`${ws.role}Token`] && ws.requestedRoom && room[`${ws.role}Token`] !== ws.ownerToken) {
      send(ws, {type: MSG.ERROR, code: ERR.OWNER_ONLY, message: '该邀请只能由创建者继续使用'})
      ws.close()
      return
    }
    const previous = room[ws.role]
    const sameParticipant = ws.ownerToken && room[`${ws.role}Token`] === ws.ownerToken
    if (previous?.readyState === WebSocket.OPEN && !sameParticipant) {
      send(ws, {type: MSG.ERROR, code: ERR.ROLE_TAKEN, message: '此房间的该角色已经在线'})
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
    send(ws, {
      type: MSG.JOINED, room: room.code, token: room[tokenKey], createdBy: room.createdBy,
      pending: true, peerOnline: !!peerOf(ws), reconnectWindowMs: reconnectLifetimeMs,
      expiresIn: room.activated ? null : Math.max(0, room.expiresAt - Date.now()),
    })
    if (room.createdBy === 'phone' && ws.role === 'expert') send(ws, {type: MSG.INVITATION, name: room.ownerName})
    if (room.phone?.readyState === WebSocket.OPEN && room.expert?.readyState === WebSocket.OPEN) {
      if (room.approvedOnce) approveRoom(room, true)
      else {
        send(room.phone, {type: MSG.JOIN_REQUEST, name: room.ownerName})
        send(room.expert, {type: MSG.PEER_ARRIVED})
      }
    }
    ws.on('message', data => {
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (rooms.get(room.code) !== room || room[ws.role] !== ws) return
      if (msg.type === MSG.PING) return send(ws, {type: MSG.PONG})
      if (msg.type === MSG.APPROVE && ws.role === 'phone' && room.expert?.readyState === WebSocket.OPEN) {
        approveRoom(room)
        return
      }
      if (msg.type === MSG.REJECT && ws.role === 'phone') {
        room.approved = false; room.approvedOnce = false
        if (room.createdBy === 'phone') room.expertToken = null
        send(room.expert, {type: MSG.REJECTED})
        room.expert?.close()
        return
      }
      if (msg.type === MSG.END_ROOM && ws.role === 'phone') {
        send(room.phone, {type: MSG.ENDED, code: END.PHONE_ENDED, reason: '求助者已结束会话'})
        send(room.expert, {type: MSG.ENDED, code: END.PHONE_ENDED, reason: '求助者已结束会话'})
        room.expert?.close(); ws.close()
        rooms.delete(room.code)
        return
      }
      if (!room.approved) return
      const allowed = [MSG.SIGNAL, MSG.FREEZE_REQUEST, MSG.FREEZE_RESULT, MSG.FROZEN_FRAME,
        MSG.FALLBACK_FRAME, MSG.ANNOTATE, MSG.DRAW_STROKE, MSG.UNDO,
        MSG.ANNOTATION_RESULT, MSG.CLEAR, MSG.STATUS]
      if (msg.type === MSG.MEDIA_RETRY && ws.role === 'phone') return send(room.expert, {type: MSG.MEDIA_RETRY})
      if (msg.type === MSG.MEDIA_READY && ws.role === 'expert') return send(room.phone, {type: MSG.MEDIA_READY, mediaId: msg.mediaId})
      if (!allowed.includes(msg.type)) return
      if (msg.type === MSG.FROZEN_FRAME && (ws.role !== 'phone' || typeof msg.image !== 'string' || !msg.image.startsWith('data:image/jpeg;base64,'))) return
      if (msg.type === MSG.FALLBACK_FRAME && (ws.role !== 'phone' || typeof msg.image !== 'string' || !msg.image.startsWith('data:image/jpeg;base64,'))) return
      if (msg.type === MSG.FREEZE_REQUEST && ws.role !== 'expert') return
      if (msg.type === MSG.FREEZE_RESULT && ws.role !== 'phone') return
      if ([MSG.ANNOTATE, MSG.DRAW_STROKE, MSG.UNDO].includes(msg.type) && ws.role !== 'expert') return
      if (msg.type === MSG.DRAW_STROKE && (!Array.isArray(msg.points) || msg.points.length > 120)) return
      if (msg.type === MSG.ANNOTATION_RESULT && ws.role !== 'phone') return
      send(peerOf(ws), msg)
    })
    ws.on('close', () => {
      const current = rooms.get(room.code)
      if (!current || current[ws.role] !== ws) return
      current[ws.role] = null
      current.approved = false
      current.lastDisconnectAt ||= Date.now()
      send(peerOf(ws), {type: MSG.PEER_LEFT, reconnectUntil: current.lastDisconnectAt + reconnectLifetimeMs})
    })
  })

  function listRooms() {
    return [...rooms.values()].map(room => {
      const phoneOnline = room.phone?.readyState === WebSocket.OPEN
      const expertOnline = room.expert?.readyState === WebSocket.OPEN
      const status = room.approved ? '进行中' : room.activated ? '等待重连' : phoneOnline && expertOnline ? '等待同意' : '等待加入'
      return {code: room.code, ownerName: room.ownerName, status, createdAt: room.createdAt, phoneOnline, expertOnline}
    })
  }
  function endRoom(code, reason, endCode = END.ADMIN_ENDED) {
    const room = rooms.get(code)
    if (!room) return false
    rooms.delete(code)
    send(room.phone, {type: MSG.ENDED, code: endCode, reason})
    send(room.expert, {type: MSG.ENDED, code: endCode, reason})
    room.phone?.close(); room.expert?.close()
    return true
  }
  function endRoomsCreatedBy(userId, code = END.ACCOUNT_DELETED) {
    let count = 0
    for (const room of rooms.values()) {
      if (room.createdById !== userId) continue
      const reason = code === END.ACCOUNT_DELETED ? '发起者已注销账号，房间已结束' : '房间已结束'
      if (endRoom(room.code, reason, code)) count++
    }
    return count
  }
  return {rooms, upgrade, listRooms, endRoom, endRoomsCreatedBy,
    close() { clearInterval(cleanup); for (const client of wss.clients) client.terminate(); wss.close() }}
}
