import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createRoomServer} from '../../server/rooms.js'
import {roomSocket} from '../helpers/socket.mjs'
import {createExpertOverlay} from '../../src/client/expert/overlay.js'

let time = 1_000_000
const service = createRoomServer({accounts: {userFor: token => token === 'owner' ? {id: 1, username: '\u6797\u4e88'} : null},
  iceServers: () => [], now: () => time, reconnectLifetimeMs: 120_000, inviteLifetimeMs: 900_000})
const server = createServer((req, res) => res.end())
server.on('upgrade', service.upgrade)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `ws://127.0.0.1:${server.address().port}`
const clients = []
function connect(query, owner = false) {
  const client = roomSocket(origin, query, owner ? 'ph_session=owner' : null)
  clients.push(client)
  return client
}
async function barrier(...peers) {
  for (const peer of peers) { peer.send({type: 'ping'}); await peer.take('pong') }
}
async function approve(phone, viewer, joined) {
  const request = await phone.take('join-request')
  assert.equal(request.participantId, joined.participantId)
  phone.send({type: 'approve', participantId: joined.participantId})
  assert.equal((await viewer.take('approved')).participantId, joined.participantId)
  await phone.take('approved')
}
function absent(peer, ...types) { assert.equal(peer.messages.some(msg => types.includes(msg.type)), false, JSON.stringify(peer.messages)) }
function drain(...peers) { peers.forEach(peer => { peer.messages.length = 0 }) }
try {
  const phone = connect('role=phone', true), p = await phone.take('joined')
  assert.equal(p.participantId, 'phone'); assert.equal(p.isCreator, true)
  // This suite covers asking for every viewer; first-consent admission has its own suite (join-consent)
  phone.send({type: 'join-policy', askEach: true})
  const viewers = [], joined = []
  for (let i = 0; i < 3; i++) {
    const viewer = connect(`role=expert&room=${p.room}`), info = await viewer.take('joined')
    assert.equal(info.name, `Viewer ${i + 1}`); assert.equal(info.isCreator, false)
    viewer.send({type: 'signal', signal: 'pending'})
    phone.send({type: 'signal', to: info.participantId, signal: 'pending'})
    await barrier(viewer, phone, viewer)
    absent(phone, 'signal'); absent(viewer, 'signal')
    await approve(phone, viewer, info)
    viewers.push(viewer); joined.push(info)
  }
  const [a, b, c] = viewers, [aj, bj, cj] = joined
  assert.equal((await connect(`role=expert&room=${p.room}`).take('error')).code, 'ROOM_FULL')
  assert.equal((await connect(`role=phone&room=${p.room}`).take('error')).code, 'ROLE_TAKEN')
  const metadata = service.listRooms()[0]
  assert.equal(metadata.viewersOnline, 3); assert.equal(metadata.viewerCount, 3); assert.equal(metadata.status, 'In progress')
  await barrier(phone, a, b, c)
  const snapshot = a.messages.filter(msg => msg.type === 'participants').at(-1).participants
  assert.equal(snapshot.length, 4); assert.equal(snapshot.filter(p => p.approved && p.online).length, 4)
  assert.equal(snapshot.filter(p => p.isCreator).length, 1)
  drain(phone, a, b, c)
  phone.send({type: 'fallback-frame', targets: [aj.participantId], image: 'data:image/jpeg;base64,YQ=='})
  await a.take('fallback-frame')
  await barrier(phone, b, c); absent(b, 'fallback-frame'); absent(c, 'fallback-frame')
  for (const type of ['signal', 'frozen-frame', 'annotation-result', 'freeze-result', 'media-retry']) {
    phone.send({type, to: aj.participantId, image: 'data:image/jpeg;base64,YQ==', signal: 'A-only', from: 'forged'})
    assert.equal((await a.take(type)).from, 'phone')
    await barrier(phone, b, c); absent(b, type); absent(c, type)
    phone.send({type, image: 'data:image/jpeg;base64,YQ=='})
    await barrier(phone, a); absent(a, type)
  }
  phone.send({type: 'fallback-frame', image: 'data:image/jpeg;base64,YQ=='})
  for (const viewer of viewers) assert.equal((await viewer.take('fallback-frame')).from, 'phone')
  // A congested viewer skips obsolete previews without blocking others or controls.
  const slowSocket = service.rooms.get(p.room).viewers.get(aj.participantId).ws
  Object.defineProperty(slowSocket, 'bufferedAmount', {configurable: true, value: 1024})
  phone.send({type: 'fallback-frame', image: 'data:image/jpeg;base64,Yg=='})
  for (const viewer of [b, c]) assert.equal((await viewer.take('fallback-frame')).image, 'data:image/jpeg;base64,Yg==')
  phone.send({type: 'status', message: 'still live'})
  await a.take('status')
  absent(a, 'fallback-frame')
  delete slowSocket.bufferedAmount
  phone.send({type: 'fallback-frame', image: 'data:image/jpeg;base64,Yw=='})
  for (const viewer of viewers) assert.equal((await viewer.take('fallback-frame')).image, 'data:image/jpeg;base64,Yw==')
  b.send({type: 'signal', from: aj.participantId, signal: 'B'})
  assert.equal((await phone.take('signal')).from, bj.participantId)
  a.send({type: 'viewer-signal', to: bj.participantId, from: cj.participantId, signal: 'audio-only'})
  assert.equal((await b.take('viewer-signal')).from, aj.participantId)
  await barrier(a, c); absent(c, 'viewer-signal')
  b.send({type: 'clear'}); await barrier(b, phone); absent(phone, 'clear')
  console.log('PASS: Three viewer approvals, room capacity, one camera, routing isolation, sender identity and clear permissions')

  a.send({type: 'freeze-request', id: 'A'})
  assert.equal((await phone.take('freeze-request')).from, aj.participantId)
  assert.equal(service.rooms.get(p.room).lock.holder, aj.participantId)
  const overlay = createExpertOverlay({$: () => ({getContext: () => ({})}), send: message => a.send(message), status() {}})
  for (const length of [2, 119, 120, 121, 239, 240, 241, 1000]) {
    const points = Array.from({length}, (_, i) => [i / (length - 1), 0.5])
    overlay.submitGesture({type: 'draw', points}, 'A')
    const received = await phone.take('draw-stroke')
    assert.ok(received.points.length <= 120)
    assert.deepEqual(received.points[0], points[0])
    assert.deepEqual(received.points.at(-1), points.at(-1))
    assert.ok(received.points.every((point, i) => i === 0 || point[0] > received.points[i - 1][0]))
  }
  b.send({type: 'freeze-request', id: 'B'})
  assert.equal((await b.take('annotation-busy')).holder, aj.participantId)
  b.send({type: 'annotate', id: 'forbidden'}); b.send({type: 'draw-stroke', points: []})
  b.send({type: 'release-annotation'})
  await barrier(b, phone); absent(phone, 'freeze-request', 'annotate', 'draw-stroke')
  assert.equal(service.rooms.get(p.room).lock.holder, aj.participantId)
  time += 59_000
  a.send({type: 'annotate', id: 'touch'})
  assert.equal((await phone.take('annotate')).from, aj.participantId)
  time += 2_000; service.sweep()
  assert.equal(service.rooms.get(p.room).lock.holder, aj.participantId, 'Annotation refreshes the idle deadline')
  time += 58_001; service.sweep()
  assert.equal(service.rooms.get(p.room).lock, null)
  assert.equal((await phone.take('release-annotation')).from, aj.participantId)
  b.send({type: 'freeze-request', id: 'B'})
  await phone.take('freeze-request')
  b.send({type: 'release-annotation'})
  assert.equal((await phone.take('release-annotation')).from, bj.participantId)
  a.send({type: 'freeze-request', id: 'A2'}); await phone.take('freeze-request')
  await a.close(); await phone.take('peer-left'); await phone.take('release-annotation')
  b.send({type: 'freeze-request', id: 'B2'}); await phone.take('freeze-request')
  phone.send({type: 'remove', participantId: bj.participantId})
  assert.equal((await b.take('ended')).code, 'REMOVED')
  assert.equal(service.rooms.get(p.room).lock, null)
  assert.equal((await connect(`role=expert&room=${p.room}&token=${bj.token}`).take('error')).code, 'REMOVED')
  const newcomer = connect(`role=expert&room=${p.room}`), nj = await newcomer.take('joined')
  await approve(phone, newcomer, nj)
  const restored = connect(`role=expert&room=${p.room}&token=${aj.token}`)
  assert.equal((await restored.take('joined')).participantId, aj.participantId)
  assert.equal((await restored.take('approved')).resumed, true)
  await phone.take('approved'); await barrier(phone)
  absent(phone, 'join-request')
  assert.equal(service.listRooms()[0].viewerCount, 3)
  console.log('PASS: Exclusive annotation control, renewal, 60-second expiry, release on exit, credential revocation and seat recovery')

  await c.close(); await phone.take('peer-left')
  time += 120_001; service.sweep()
  assert.equal(service.rooms.get(p.room).viewers.has(cj.participantId), false)
  assert.equal(service.rooms.has(p.room), true, 'Viewer expiry only removes that seat')
  assert.equal(service.listRooms()[0].viewerCount, 2)
  await phone.close()
  await restored.take('peer-left'); await newcomer.take('peer-left')
  const deadline = service.rooms.get(p.room).phone.lastDisconnectAt
  const retry = connect(`role=expert&room=${p.room}&token=${aj.token}`)
  await retry.take('joined'); await retry.close()
  assert.equal(service.rooms.get(p.room).phone.lastDisconnectAt, deadline)
  time += 120_001; service.sweep()
  assert.equal((await newcomer.take('ended')).code, 'ROOM_EXPIRED')
  assert.equal(service.rooms.has(p.room), false)

  const owner = connect('role=expert&create=1', true), oj = await owner.take('joined')
  assert.equal(oj.name, '\u6797\u4e88'); assert.equal(oj.isCreator, true)
  const camera = connect(`role=phone&room=${oj.room}`); await camera.take('joined')
  await approve(camera, owner, oj)
  owner.send({type: 'clear', from: 'fake'})
  assert.equal((await camera.take('clear')).from, oj.participantId)
  const other = connect(`role=expert&room=${oj.room}`), otherJoined = await other.take('joined')
  assert.equal((await other.take('approved')).auto, true); await camera.take('approved')
  other.send({type: 'end-room'}); await barrier(other, camera)
  assert.equal(service.rooms.has(oj.room), true, 'Only the phone and the creator end a room')
  await owner.close(); await camera.take('peer-left')
  time += 120_001; service.sweep()
  assert.equal(service.rooms.has(oj.room), true, 'A viewer creator leaving never ends the room')
  camera.send({type: 'clear'})
  assert.equal((await other.take('clear')).from, 'phone')
  camera.send({type: 'end-room'})
  assert.equal((await other.take('ended')).code, 'PHONE_ENDED')
  console.log('PASS: Independent seat and room expiry, fixed phone recovery deadline, and creator-only clear and end controls')
} finally {
  await Promise.all(clients.map(client => client.close()))
  service.close(); await new Promise(resolve => server.close(resolve))
}
