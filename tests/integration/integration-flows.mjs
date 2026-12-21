import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {roomSocket} from '../helpers/socket.mjs'

// Real HTTP, SQLite sessions and WebSocket routing through server.js.
// Endpoint clients emulate phone/viewer messages; no camera or AR is exercised.
const base = process.env.BASE_URL || 'http://127.0.0.1:5173'
const password = 'Integration2026!'
async function api(path, cookie, body) {
  const response = await fetch(`${base}${path}`, {method: body === undefined ? 'GET' : 'POST',
    headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})},
    ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(5000)})
  return {status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0]}
}
async function account() {
  const username = `i${randomBytes(7).toString('hex')}`
  const result = await api('/api/register', null, {username, password})
  assert.equal(result.status, 201)
  return {...result, username}
}
function clients(t) {
  const peers = [], owners = []
  t.after(async () => {
    for (const [room, owner] of owners) await api(`/api/rooms/${room}/end`, owner.cookie, {})
    await Promise.all(peers.map(peer => peer.close()))
  })
  const connect = (query, cookie) => {
    const peer = roomSocket(base.replace(/^http/, 'ws'), query, cookie)
    peers.push(peer)
    return peer
  }
  const pair = async (owner, role = 'phone') => {
    const creator = connect(role === 'phone' ? 'role=phone' : 'role=expert&create=1', owner.cookie)
    const created = await creator.take('joined')
    owners.push([created.room, owner])
    const guest = connect(`role=${role === 'phone' ? 'expert' : 'phone'}&room=${created.room}`)
    const joined = await guest.take('joined')
    const phone = role === 'phone' ? creator : guest, viewer = role === 'phone' ? guest : creator
    const p = role === 'phone' ? created : joined, v = role === 'phone' ? joined : created
    assert.equal((await phone.take('join-request')).participantId, v.participantId)
    return {phone, viewer, p, v, room: created.room}
  }
  return {connect, pair}
}
async function barrier(...peers) {
  for (const peer of peers) { peer.send({type: 'ping'}); await peer.take('pong') }
}
async function approve({phone, viewer, v}) {
  phone.send({type: 'approve', participantId: v.participantId})
  const received = await viewer.take('approved')
  assert.deepEqual(await phone.take('approved'), received)
  assert.equal(received.participantId, v.participantId)
  assert.ok(Array.isArray(received.iceServers))
}
const absent = (peer, types) => assert.deepEqual(peer.messages.filter(m => types.includes(m.type)), [])

for (const role of ['phone', 'expert']) test(`IT01-${role}: account -> consent -> freeze/result -> HTTP end`, {timeout: 20000}, async t => {
  const owner = await account(), {pair, connect} = clients(t)
  const flow = await pair(owner, role), {phone, viewer, v, room} = flow
  viewer.send({type: 'freeze-request', id: 'before-consent'})
  await barrier(viewer, phone)
  absent(phone, ['freeze-request'])
  await approve(flow)
  const mine = await api('/api/rooms/mine', owner.cookie)
  assert.equal(mine.status, 200)
  assert.deepEqual(mine.data.rooms.map(r => [r.code, r.createdBy, r.phoneOnline, r.viewersOnline]), [[room, role, true, 1]])
  viewer.send({type: 'freeze-request', id: 'frame-1', kind: 'spatial', from: 'forged'})
  assert.equal((await phone.take('freeze-request')).from, v.participantId)
  const frame = {type: 'frozen-frame', to: v.participantId, id: 'frame-1', kind: 'spatial',
    image: 'data:image/jpeg;base64,YQ==', width: 640, height: 480, arrows: [], trackingReady: true}
  phone.send(frame)
  assert.deepEqual(await viewer.take('frozen-frame'), {...frame, from: 'phone'})
  viewer.send({type: 'annotate', id: 'frame-1', x: 0.25, y: 0.75})
  assert.deepEqual(await phone.take('annotate'), {type: 'annotate', id: 'frame-1', x: 0.25, y: 0.75, from: v.participantId})
  const result = {type: 'annotation-result', to: v.participantId, ok: true, kind: 'arrow', markerId: 1, count: 1}
  phone.send(result)
  assert.deepEqual(await viewer.take('annotation-result'), {...result, from: 'phone'})
  viewer.send({type: 'release-annotation'})
  assert.equal((await phone.take('release-annotation')).from, v.participantId)
  assert.equal((await api(`/api/rooms/${room}/end`, owner.cookie, {})).status, 200)
  for (const peer of [phone, viewer]) assert.equal((await peer.take('ended')).code, 'OWNER_ENDED')
  assert.deepEqual((await api('/api/rooms/mine', owner.cookie)).data.rooms, [])
  assert.equal((await connect(`role=expert&room=${room}&token=${v.token}`).take('error')).code, 'ROOM_NOT_FOUND')
})

test('IT02: cross-room targets, broadcasts, locks and HTTP ownership stay isolated', {timeout: 20000}, async t => {
  const a = await account(), b = await account(), {pair} = clients(t)
  const x = await pair(a), y = await pair(b)
  await approve(x); await approve(y)
  x.phone.send({type: 'signal', to: y.v.participantId, signal: {type: 'offer', sdp: 'cross-room'}})
  x.viewer.send({type: 'viewer-signal', to: y.v.participantId, signal: {type: 'offer', sdp: 'cross-room'}})
  x.phone.send({type: 'fallback-frame', targets: [y.v.participantId], image: 'data:image/jpeg;base64,YQ=='})
  await barrier(x.phone, x.viewer, y.viewer)
  absent(y.viewer, ['signal', 'viewer-signal', 'fallback-frame'])
  x.phone.send({type: 'status', message: 'room-a-only'})
  assert.equal((await x.viewer.take('status')).message, 'room-a-only')
  await barrier(y.viewer); absent(y.viewer, ['status'])
  for (const flow of [x, y]) {
    flow.viewer.send({type: 'freeze-request', id: flow.room})
    assert.equal((await flow.phone.take('freeze-request')).id, flow.room)
  }
  assert.equal((await api(`/api/rooms/${x.room}/end`, b.cookie, {})).status, 404)
  assert.equal((await api(`/api/rooms/${x.room}/end`, a.cookie, {})).status, 200)
  assert.equal((await x.viewer.take('ended')).code, 'OWNER_ENDED')
  y.viewer.send({type: 'annotate', id: y.room, x: 0.5, y: 0.5})
  assert.equal((await y.phone.take('annotate')).from, y.v.participantId)
  assert.deepEqual((await api('/api/rooms/mine', b.cookie)).data.rooms.map(r => r.code), [y.room])
})

test('IT03: malformed wire input leaves approval and later messages usable', {timeout: 20000}, async t => {
  const owner = await account(), {pair} = clients(t), flow = await pair(owner)
  const {phone, viewer, v} = flow
  for (const raw of ['{', 'null', '[]', '42']) viewer.ws.send(raw)
  phone.send({type: 'approve'})
  await barrier(phone, viewer)
  absent(viewer, ['approved'])
  await approve(flow)
  phone.send({type: 'frozen-frame', to: v.participantId, image: 'data:text/html;base64,YQ=='})
  phone.send({type: 'signal', signal: {type: 'offer', sdp: 'missing-target'}})
  viewer.send({type: 'freeze-request', id: 'recover'})
  await phone.take('freeze-request')
  viewer.send({type: 'draw-stroke', id: 'recover', points: Array.from({length: 121}, () => [0.5, 0.5])})
  await barrier(viewer, phone, viewer)
  absent(phone, ['draw-stroke']); absent(viewer, ['frozen-frame', 'signal'])
  viewer.send({type: 'draw-stroke', id: 'recover', points: [[0.1, 0.2], [0.3, 0.4]]})
  assert.deepEqual((await phone.take('draw-stroke')).points, [[0.1, 0.2], [0.3, 0.4]])
  phone.send({type: 'freeze-result', to: v.participantId, id: 'recover', ok: false, reason: 'Camera is in background'})
  assert.equal((await viewer.take('freeze-result')).ok, false)
})

test('IT04: password rotation revokes HTTP and new-room access, new cookie resumes ownership', {timeout: 20000}, async t => {
  const owner = await account(), {pair, connect} = clients(t), flow = await pair(owner, 'expert')
  await approve(flow)
  const old = owner.cookie
  const changed = await api('/api/account/password', old, {currentPassword: password, newPassword: 'ChangedIntegration2026!'})
  assert.equal(changed.status, 200); assert.notEqual(changed.cookie, old)
  owner.cookie = changed.cookie
  assert.equal((await api('/api/me', old)).data.user, null)
  assert.equal((await api('/api/rooms/mine', old)).status, 401)
  assert.equal((await connect('role=expert&create=1', old).take('error')).code, 'LOGIN_REQUIRED')
  const resumed = connect(`role=expert&room=${flow.room}`, owner.cookie)
  const joined = await resumed.take('joined')
  assert.equal(joined.participantId, flow.v.participantId); assert.equal(joined.isCreator, true)
  assert.equal((await resumed.take('approved')).resumed, true)
  assert.equal((await flow.viewer.take('ended')).code, 'REPLACED')
})

test('IT05: account deletion ends both room origins, invalidates tokens and preserves another owner', {timeout: 25000}, async t => {
  const owner = await account(), other = await account(), {pair, connect} = clients(t)
  const flows = [await pair(owner), await pair(owner, 'expert')], retained = await pair(other)
  for (const flow of [...flows, retained]) await approve(flow)
  assert.equal((await api('/api/account/delete', owner.cookie, {password: 'incorrect'})).status, 401)
  assert.equal((await api('/api/rooms/mine', owner.cookie)).data.rooms.length, 2)
  const deleted = await api('/api/account/delete', owner.cookie, {password})
  assert.equal(deleted.status, 200); assert.deepEqual(deleted.data, {ok: true})
  for (const flow of flows) {
    for (const peer of [flow.phone, flow.viewer]) assert.equal((await peer.take('ended')).code, 'ACCOUNT_DELETED')
    assert.equal((await connect(`role=expert&room=${flow.room}&token=${flow.v.token}`).take('error')).code, 'ROOM_NOT_FOUND')
  }
  assert.equal((await api('/api/me', owner.cookie)).data.user, null)
  assert.equal((await api('/api/login', null, {username: owner.username, password})).status, 401)
  assert.deepEqual((await api('/api/rooms/mine', other.cookie)).data.rooms.map(r => r.code), [retained.room])
  retained.viewer.send({type: 'freeze-request', id: 'still-live'})
  assert.equal((await retained.phone.take('freeze-request')).id, 'still-live')
})
