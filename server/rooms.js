import {MSG, ERR, END} from '../src/protocol.js'
import {randomBytes} from 'node:crypto'
import {WebSocketServer, WebSocket} from 'ws'
import {sessionToken} from './accounts.js'
import {createRoomAttempts} from './room-attempts.js'
import {clientAddress, isSecure} from './client-address.js'
import {createRoom, participant, online, activeViewers, expired, members, roomStatus} from './room-model.js'

export function createRoomServer({accounts, iceServers, inviteLifetimeMs = 15 * 60_000,
  reconnectLifetimeMs = 5 * 60_000, publicOrigin = null, now = Date.now,
  maxRoomsPerUser = Number(process.env.MAX_ROOMS_PER_USER || 3), maxViewers = Number(process.env.MAX_VIEWERS || 3),
  annotationIdleMs = Number(process.env.ANNOTATION_IDLE_MS || 60_000)}) {
  for (const [key, value] of Object.entries({MAX_ROOMS_PER_USER: maxRoomsPerUser, MAX_VIEWERS: maxViewers, ANNOTATION_IDLE_MS: annotationIdleMs})) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${key} 必须是正整数`)
  }
  const rooms = new Map(), roomAttempts = createRoomAttempts(now)
  const wss = new WebSocketServer({noServer: true, maxPayload: 2_000_000})
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const all = room => [room.phone, ...activeViewers(room)].filter(Boolean)
  const isExpired = room => expired(room, now(), reconnectLifetimeMs)
  function send(person, message) {
    const ws = person?.ws || person
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
  }
  function broadcast(recipients, message) {
    // A JPEG can be large. Serialize it once, and only if a recipient can accept it now.
    let encoded
    for (const person of recipients) {
      if (!online(person)) continue
      if (message.type === MSG.FALLBACK_FRAME && person.ws.bufferedAmount > 0) continue
      encoded ??= JSON.stringify(message)
      person.ws.send(encoded)
    }
  }
  const broadcastMembers = room => broadcast(all(room), {type: MSG.PARTICIPANTS, participants: members(room)})
  const lockMessage = room => ({type: MSG.ANNOTATION_LOCK, holder: room.lock?.holder || null, name: room.viewers.get(room.lock?.holder)?.name || ''})
  const broadcastLock = room => broadcast(all(room), lockMessage(room))
  function releaseLock(room, holder) {
    if (room.lock?.holder !== holder) return
    room.lock = null
    send(room.phone, {type: MSG.RELEASE_ANNOTATION, from: holder}); broadcastLock(room)
  }
  function approvePair(room, viewer, resumed = false, auto = false) {
    if (!online(room.phone) || !online(viewer)) return
    viewer.approved = viewer.approvedOnce = room.activated = room.consented = true
    viewer.rejected = viewer.declined = false
    if (viewer.userId !== null) { room.approvedUserIds.add(viewer.userId); room.declinedUserIds.delete(viewer.userId) }
    const message = {type: MSG.APPROVED, participantId: viewer.id, name: viewer.name, iceServers: iceServers(viewer.id), resumed, auto}
    broadcast([room.phone, viewer], message)
  }
  // Once the phone has agreed to share, later viewers come straight in unless it asked to approve each one.
  // An account it already let in comes back without asking; anyone it turned down is always asked.
  function admitsWithoutAsking(room, viewer) {
    const account = viewer.userId !== null
    if (viewer.declined || (account && room.declinedUserIds.has(viewer.userId))) return false
    return (room.consented && !room.askEach) || (account && room.approvedUserIds.has(viewer.userId))
  }
  function admit(room, viewer) {
    if (viewer.approvedOnce) approvePair(room, viewer, true)
    else if (admitsWithoutAsking(room, viewer)) approvePair(room, viewer, false, true)
    else requestApproval(room, viewer)
  }
  function admitWaiting(room) {
    for (const viewer of activeViewers(room)) {
      if (online(viewer) && !viewer.approvedOnce && admitsWithoutAsking(room, viewer)) approvePair(room, viewer, false, true)
    }
  }
  function requestApproval(room, viewer) {
    if (!online(room.phone) || !online(viewer)) return
    send(room.phone, {type: MSG.JOIN_REQUEST, participantId: viewer.id, name: viewer.name})
    send(viewer, {type: MSG.PEER_ARRIVED})
  }
  function endRoom(code, reason, endCode = END.ADMIN_ENDED) {
    const room = rooms.get(code)
    if (!room) return false
    rooms.delete(code)
    for (const p of all(room)) { send(p, {type: MSG.ENDED, code: endCode, reason}); p.ws?.close() }
    return true
  }
  function sweep() {
    roomAttempts.prune()
    for (const room of rooms.values()) {
      if (isExpired(room)) { endRoom(room.code, 'The room expired', END.ROOM_EXPIRED); continue }
      if (room.lock && now() - room.lock.touchedAt > annotationIdleMs) releaseLock(room, room.lock.holder)
      let changed = false
      for (const viewer of room.viewers.values()) {
        if (!online(viewer) && viewer.lastDisconnectAt !== null && now() - viewer.lastDisconnectAt > reconnectLifetimeMs) {
          releaseLock(room, viewer.id); room.viewers.delete(viewer.id); changed = true
        }
      }
      if (changed) broadcastMembers(room)
    }
  }
  const cleanup = setInterval(sweep, Math.min(30_000, annotationIdleMs, reconnectLifetimeMs)).unref()
  function upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname !== '/ws') return
    const room = url.searchParams.get('room')?.toUpperCase(), role = url.searchParams.get('role')
    const create = role === 'expert' && url.searchParams.get('create') === '1'
    if (req.headers.origin !== undefined) {
      let sameOrigin
      try { sameOrigin = new URL(`${isSecure(req) ? 'https' : 'http'}://${req.headers.host}`).origin } catch { sameOrigin = null }
      if (req.headers.origin !== sameOrigin && req.headers.origin !== publicOrigin) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); return
      }
    }
    const user = accounts.userFor(sessionToken(req.headers.cookie))
    if (user?.mustChangePassword) {
      const body = JSON.stringify({code: ERR.PASSWORD_CHANGE_REQUIRED, error: 'Please set a new password first'})
      socket.end(['HTTP/1.1 403 Forbidden', 'Content-Type: application/json; charset=utf-8', 'Cache-Control: no-store',
        `Content-Length: ${Buffer.byteLength(body)}`, 'Connection: close', '', body].join('\r\n')); return
    }
    if (!['phone', 'expert'].includes(role) || (role === 'expert' && !create && !/^[A-Z2-9]{6}$/.test(room || ''))) { socket.destroy(); return }
    wss.handleUpgrade(req, socket, head, ws => {
      Object.assign(ws, {role, create, requestedRoom: room, ownerToken: url.searchParams.get('token'), user,
        typedName: url.searchParams.get('name') || '', address: clientAddress(req)})
      wss.emit('connection', ws)
    })
  }
  function fail(ws, code, message) { send(ws, {type: MSG.ERROR, code, message}); ws.close() }
  // A deliberate leave frees the seat at once instead of holding it for reconnection.
  function leave(room, viewer) {
    const {ws} = viewer
    releaseLock(room, viewer.id); room.viewers.delete(viewer.id)
    viewer.ws = null
    if (viewer.approvedOnce) send(room.phone, {type: MSG.PEER_LEFT, from: viewer.id, left: true})
    ws?.close()
    broadcastMembers(room)
  }
  const selectViewer = (room, msg) => room.viewers.get(msg.participantId)
  const targetViewer = (room, msg) => room.viewers.get(msg.to)
  wss.on('connection', ws => {
    // Protocol errors (including maxPayload/invalid UTF-8) belong to this socket;
    // an unhandled EventEmitter error would otherwise bring down every room.
    ws.on('error', () => ws.close())
    sweep()
    if (roomAttempts.blocked(ws.address)) return fail(ws, ERR.TOO_MANY_ATTEMPTS, 'Too many attempts. Please try again later')
    const creating = ws.create || (ws.role === 'phone' && !ws.requestedRoom)
    if (creating && !ws.user) return fail(ws, ERR.LOGIN_REQUIRED, 'Please sign in first')
    if (creating) {
      // Only abandoned, never-approved rooms are disposable; preserve reconnecting sessions.
      for (const old of rooms.values()) {
        if (old.createdById === ws.user.id && !old.activated && !all(old).some(online)) {
          endRoom(old.code, 'The host created a new room', END.ROOM_EXPIRED)
        }
      }
    }
    if (creating && [...rooms.values()].filter(room => room.createdById === ws.user.id).length >= maxRoomsPerUser) {
      return fail(ws, ERR.ROOM_LIMIT, `You already have ${maxRoomsPerUser} open rooms. End one you no longer need before creating another`)
    }
    let room = rooms.get(ws.requestedRoom)
    if (creating) {
      let code
      do { code = Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]).join('') } while (rooms.has(code))
      room = createRoom(code, ws.role, ws.user, now(), inviteLifetimeMs); rooms.set(code, room)
    }
    if (!room) {
      const locked = roomAttempts.fail(ws.address)
      return fail(ws, locked ? ERR.TOO_MANY_ATTEMPTS : ERR.ROOM_NOT_FOUND, locked ? 'Too many attempts. Please try again later' : 'The room doesn’t exist or the invite expired')
    }
    // The signed-in initiator gets their side back from any tab or device, not only the one holding the token.
    const owner = !!ws.user && ws.user.id === room.createdById && ws.role === (room.createdBy === 'phone' ? 'phone' : 'expert')
    let person
    if (ws.role === 'phone') {
      person = room.phone
      if (person && !creating && person.token !== ws.ownerToken && !owner) {
        if (online(person)) return fail(ws, ERR.ROLE_TAKEN, 'Someone is already in this role')
        if (room.createdBy === 'phone') return fail(ws, ERR.OWNER_ONLY, 'Only the creator can continue with this invite')
        // The invited phone reopened its link in a new tab or app. Whoever holds this page
        // decides afresh what to share, so every viewer asks again.
        Object.assign(person, {token: randomBytes(24).toString('base64url'), userId: ws.user?.id ?? null, name: ws.user?.username || 'Camera'})
        for (const viewer of room.viewers.values()) viewer.approved = viewer.approvedOnce = false
        room.consented = false; room.approvedUserIds.clear()
      }
      if (!person) room.phone = person = participant(room, 'phone', ws.user)
    } else {
      if (room.removedTokens.has(ws.ownerToken) || (ws.user && room.removedUserIds.has(ws.user.id))) {
        return fail(ws, ERR.REMOVED, 'You were removed from the room')
      }
      person = creating ? room.viewers.get(room.creatorViewerId) : [...room.viewers.values()].find(v => v.token === ws.ownerToken)
      if (!person && owner) person = room.viewers.get(room.creatorViewerId)
      // An expired/unknown viewer token joins afresh and must obtain consent again.
      if (!person || person.rejected || (!person.approvedOnce && !online(person))) {
        if (activeViewers(room).length >= maxViewers) return fail(ws, ERR.ROOM_FULL, 'This room is full')
        if (!person) {
          person = participant(room, 'expert', ws.user, ws.typedName); room.viewers.set(person.id, person)
          if (owner) room.creatorViewerId = person.id
        }
        person.rejected = false
      }
    }
    const previous = person.ws
    if (previous) releaseLock(room, person.id)
    person.ws = ws; person.lastDisconnectAt = null
    ws.participantId = person.id
    if (ws.requestedRoom) roomAttempts.reset(ws.address)
    if (previous && previous !== ws) {
      // A page still holding the seat is another tab or device: say why, so it stops instead of
      // reconnecting and taking the seat back. A dead connection never receives this.
      send(previous, {type: MSG.ENDED, code: END.REPLACED, reason: 'This room is open in another tab'})
      previous.close()
      setTimeout(() => previous.terminate(), 1000).unref()
    }
    send(person, {type: MSG.JOINED, room: room.code, participantId: person.id, name: person.name, token: person.token,
      createdBy: room.createdBy, isCreator: person.role === room.createdBy && (person.role === 'phone' || person.id === room.creatorViewerId),
      pending: true, peerOnline: ws.role === 'phone' ? activeViewers(room).some(online) : online(room.phone),
      reconnectWindowMs: reconnectLifetimeMs, expiresIn: room.activated ? null : Math.max(0, room.expiresAt - now()),
      ...(ws.role === 'phone' ? {askEach: room.askEach} : {})})
    if (room.createdBy === 'phone' && ws.role === 'expert') send(person, {type: MSG.INVITATION, name: room.ownerName})
    for (const viewer of ws.role === 'phone' ? activeViewers(room) : [person]) admit(room, viewer)
    broadcastMembers(room); send(person, lockMessage(room))
    ws.on('message', data => {
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (!msg || typeof msg !== 'object' || rooms.get(room.code) !== room || person.ws !== ws) return
      if (isExpired(room)) { endRoom(room.code, 'The room expired', END.ROOM_EXPIRED); return }
      if (msg.type === MSG.PING) return send(person, {type: MSG.PONG})
      if (ws.role === 'phone') {
        if (msg.type === MSG.END_ROOM) { endRoom(room.code, 'The person sharing ended the session', END.PHONE_ENDED); return }
        if (msg.type === MSG.JOIN_POLICY) {
          room.askEach = msg.askEach === true
          if (!room.askEach) admitWaiting(room)
          return
        }
        if ([MSG.APPROVE, MSG.REJECT, MSG.REMOVE].includes(msg.type)) {
          const viewer = selectViewer(room, msg)
          if (!viewer || viewer.removed) return
          if (msg.type === MSG.APPROVE) { approvePair(room, viewer); admitWaiting(room) }
          else {
            releaseLock(room, viewer.id); viewer.approved = viewer.approvedOnce = false; viewer.lastDisconnectAt = now()
            if (msg.type === MSG.REMOVE) {
              viewer.removed = true; room.removedTokens.add(viewer.token); room.viewers.delete(viewer.id)
              if (viewer.userId !== null) room.removedUserIds.add(viewer.userId)
              if (viewer.id === room.creatorViewerId) room.creatorViewerId = null
              send(viewer, {type: MSG.ENDED, code: END.REMOVED, reason: 'You were removed from the room'})
            } else {
              viewer.rejected = viewer.declined = true
              if (viewer.userId !== null) { room.declinedUserIds.add(viewer.userId); room.approvedUserIds.delete(viewer.userId) }
              send(viewer, {type: MSG.REJECTED})
            }
            viewer.ws?.close(); viewer.ws = null
          }
          broadcastMembers(room); return
        }
        if ([MSG.CLEAR, MSG.STATUS, MSG.FALLBACK_FRAME].includes(msg.type)) {
          if (msg.type === MSG.FALLBACK_FRAME && (typeof msg.image !== 'string' || !msg.image.startsWith('data:image/jpeg;base64,'))) return
          const targets = msg.type === MSG.FALLBACK_FRAME ? msg.targets : undefined
          if (targets !== undefined && !Array.isArray(targets)) return
          const recipients = activeViewers(room).filter(viewer => viewer.approved && (targets === undefined || targets.includes(viewer.id)))
          return broadcast(recipients, {...msg, from: person.id})
        }
        if (![MSG.SIGNAL, MSG.MEDIA_RETRY, MSG.FROZEN_FRAME, MSG.FREEZE_RESULT, MSG.ANNOTATION_RESULT].includes(msg.type)) return
        if (msg.type === MSG.FROZEN_FRAME && (typeof msg.image !== 'string' || !msg.image.startsWith('data:image/jpeg;base64,'))) return
        const target = targetViewer(room, msg)
        if (target?.approved && online(target)) send(target, {...msg, from: person.id})
        return
      }
      if (msg.type === MSG.END_ROOM) {
        if (person.id === room.creatorViewerId) endRoom(room.code, 'The host ended the room', END.OWNER_ENDED)
        return
      }
      if (msg.type === MSG.LEAVE) { leave(room, person); return }
      if (!person.approved) return
      if (msg.type === MSG.RELEASE_ANNOTATION) { releaseLock(room, person.id); return }
      if (msg.type === MSG.VIEWER_SIGNAL) {
        const target = room.viewers.get(msg.to)
        if (target && target !== person && target.approved && online(target)) send(target, {...msg, from: person.id})
        return
      }
      const allowed = [MSG.SIGNAL, MSG.MEDIA_READY, MSG.FREEZE_REQUEST, MSG.ANNOTATE, MSG.DRAW_STROKE, MSG.UNDO, MSG.CLEAR]
      if (!online(room.phone) || !allowed.includes(msg.type)) return
      if (msg.type === MSG.CLEAR && person.id !== room.creatorViewerId) return
      if (msg.type === MSG.DRAW_STROKE && (!Array.isArray(msg.points) || msg.points.length > 120)) return
      if (room.lock && now() - room.lock.touchedAt > annotationIdleMs) releaseLock(room, room.lock.holder)
      if (msg.type === MSG.FREEZE_REQUEST) {
        if (room.lock && room.lock.holder !== person.id) return send(person, {...lockMessage(room), type: MSG.ANNOTATION_BUSY})
        const changed = !room.lock
        room.lock = {holder: person.id, touchedAt: now()}
        if (changed) broadcastLock(room)
      }
      if ([MSG.ANNOTATE, MSG.DRAW_STROKE].includes(msg.type)) {
        if (room.lock?.holder !== person.id) return
        room.lock.touchedAt = now()
      }
      send(room.phone, {...msg, from: person.id})
    })
    ws.on('close', () => {
      if (rooms.get(room.code) !== room || person.ws !== ws) return
      person.ws = null; person.lastDisconnectAt = now(); releaseLock(room, person.id)
      if (ws.role === 'phone') for (const viewer of activeViewers(room)) send(viewer, {type: MSG.PEER_LEFT, from: person.id, reconnectUntil: now() + reconnectLifetimeMs})
      else {
        person.approved = false
        if (person.approvedOnce) send(room.phone, {type: MSG.PEER_LEFT, from: person.id, reconnectUntil: now() + reconnectLifetimeMs})
        // Keep the creator's identity for a short recovery, without reserving a seat before approval.
        else if (person.id !== room.creatorViewerId) room.viewers.delete(person.id)
      }
      broadcastMembers(room)
    })
  })
  function lookupRoom(code, address, user) {
    sweep()
    if (roomAttempts.blocked(address)) return {error: ERR.TOO_MANY_ATTEMPTS}
    const room = rooms.get(code)
    if (!room || isExpired(room)) {
      if (room) endRoom(code, 'The room expired', END.ROOM_EXPIRED)
      return {error: roomAttempts.fail(address) ? ERR.TOO_MANY_ATTEMPTS : ERR.ROOM_NOT_FOUND}
    }
    roomAttempts.reset(address)
    const taken = online(room.phone) || (room.createdBy === 'phone' && room.createdById !== user?.id)
    return {room: room.code, camera: taken ? 'taken' : 'open'}
  }
  function listRooms() {
    return [...rooms.values()].map(room => ({code: room.code, ownerName: room.ownerName, status: roomStatus(room), createdAt: room.createdAt,
      phoneOnline: online(room.phone), viewersOnline: activeViewers(room).filter(online).length, viewerCount: activeViewers(room).length}))
  }
  function roomsCreatedBy(userId) {
    sweep()
    return [...rooms.values()].filter(room => room.createdById === userId).map(room => ({code: room.code, createdBy: room.createdBy,
      status: roomStatus(room), createdAt: room.createdAt, phoneOnline: online(room.phone), viewersOnline: activeViewers(room).filter(online).length}))
  }
  function endRoomBy(code, userId) {
    return rooms.get(code)?.createdById === userId && endRoom(code, 'The host ended the room', END.OWNER_ENDED)
  }
  function endRoomsCreatedBy(userId, code = END.ACCOUNT_DELETED) {
    let count = 0
    for (const room of rooms.values()) if (room.createdById === userId) {
      if (endRoom(room.code, code === END.ACCOUNT_DELETED ? 'The host deleted their account, so the room ended' : 'The room has ended', code)) count++
    }
    return count
  }
  return {rooms, upgrade, lookupRoom, listRooms, endRoom, endRoomsCreatedBy, roomsCreatedBy, endRoomBy, sweep,
    close() { clearInterval(cleanup); for (const client of wss.clients) client.terminate(); wss.close() }}
}
