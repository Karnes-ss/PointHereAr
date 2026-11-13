import {randomBytes} from 'node:crypto'
import {WebSocket} from 'ws'

export const online = person => person?.ws?.readyState === WebSocket.OPEN
export const activeViewers = room => [...room.viewers.values()].filter(person =>
  !person.removed && !person.rejected && (online(person) || person.approvedOnce))
// Guests may type a name so others can tell who joined; "(guest)" keeps it apart from account names.
export function guestName(raw) {
  const name = Array.from(String(raw || '').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim()).slice(0, 20).join('').trim()
  return name ? `${name} (guest)` : ''
}
export function participant(room, role, user, typedName = '') {
  const number = role === 'expert' ? room.nextViewerNumber++ : null
  const base = user?.username || (role === 'phone' ? 'Camera' : guestName(typedName) || `Viewer ${number}`)
  const taken = new Set([...room.viewers.values()].map(viewer => viewer.name))
  let name = base
  for (let n = 2; role === 'expert' && taken.has(name); n++) name = `${base} ${n}`
  return {id: role === 'phone' ? 'phone' : randomBytes(8).toString('hex'), token: randomBytes(24).toString('base64url'),
    ws: null, role, userId: user?.id ?? null, name,
    approved: role === 'phone', approvedOnce: false, declined: false, lastDisconnectAt: null, removed: false}
}
export function createRoom(code, createdBy, user, time, inviteLifetimeMs) {
  const room = {code, createdBy, createdById: user.id, ownerName: user.username, createdAt: time,
    expiresAt: time + inviteLifetimeMs, activated: false, phone: null, viewers: new Map(),
    nextViewerNumber: 1, lock: null, creatorViewerId: null, removedTokens: new Set(), removedUserIds: new Set(),
    // Join consent: the phone agrees once, then later viewers come straight in unless it asks to approve each one.
    consented: false, askEach: false, approvedUserIds: new Set(), declinedUserIds: new Set()}
  const owner = participant(room, createdBy, user)
  if (createdBy === 'phone') room.phone = owner
  else { room.viewers.set(owner.id, owner); room.creatorViewerId = owner.id }
  return room
}
export function expired(room, time, lifetime) {
  return !room || (!room.activated && time > room.expiresAt)
    || (room.activated && room.phone?.lastDisconnectAt != null && !online(room.phone) && time - room.phone.lastDisconnectAt > lifetime)
}
export function members(room) {
  return [room.phone, ...activeViewers(room)].filter(Boolean).map(p => ({id: p.id, name: p.name, role: p.role,
    approved: p.approved, online: online(p), isCreator: p.role === room.createdBy && (p.role === 'phone' || p.id === room.creatorViewerId)}))
}
export function roomStatus(room) {
  const viewers = activeViewers(room)
  if (online(room.phone) && viewers.some(p => online(p) && p.approved)) return 'In progress'
  if (room.activated && (!online(room.phone) || viewers.some(p => p.approvedOnce && !online(p)))) return 'Reconnecting'
  return online(room.phone) && viewers.some(online) ? 'Waiting for approval' : 'Waiting to join'
}
