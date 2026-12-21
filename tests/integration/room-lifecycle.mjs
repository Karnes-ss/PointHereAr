import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createRoomServer} from '../../server/rooms.js'
import {createApiHandler} from '../../server/api.js'
import {roomSocket} from '../helpers/socket.mjs'

let now = 1_000_000
const accounts = {userFor: token => token ? {id: token, username: token} : null}
const service = createRoomServer({accounts, iceServers: () => [], now: () => now, reconnectLifetimeMs: 300_000})
const server = createServer((req, res) => res.end())
server.on('upgrade', service.upgrade)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `ws://127.0.0.1:${server.address().port}`, clients = []
function connect(query, user) {
  const client = roomSocket(origin, query, user ? `ph_session=${user}` : null)
  clients.push(client); return client
}
async function barrier(peer) { peer.send({type: 'ping'}); await peer.take('pong') }
async function approve(phone, viewer, info) {
  assert.equal((await phone.take('join-request')).participantId, info.participantId)
  phone.send({type: 'approve', participantId: info.participantId})
  await viewer.take('approved'); await phone.take('approved')
}
try {
  const phone = connect('role=phone', 'owner'), p = await phone.take('joined')
  const pending = []
  for (let i = 0; i < 3; i++) {
    const viewer = connect(`role=expert&room=${p.room}`)
    pending.push({viewer, info: await viewer.take('joined')}); await phone.take('join-request')
  }
  assert.equal((await connect(`role=expert&room=${p.room}`).take('error')).code, 'ROOM_FULL')
  for (const {viewer} of pending) await viewer.close()
  await barrier(phone)
  assert.equal(service.rooms.get(p.room).viewers.size, 0)
  assert.equal(phone.messages.some(msg => msg.type === 'peer-left'), false)
  const fresh = connect(`role=expert&room=${p.room}&token=${pending[0].info.token}`), f = await fresh.take('joined')
  assert.notEqual(f.participantId, pending[0].info.participantId)
  fresh.send({type: 'signal', signal: 'blocked'}); await barrier(fresh); await barrier(phone)
  assert.equal(phone.messages.some(msg => msg.type === 'signal'), false)
  await approve(phone, fresh, f)
  await fresh.close(); await phone.take('peer-left')
  now += 300_001; service.sweep()
  const expired = connect(`role=expert&room=${p.room}&token=${f.token}`), e = await expired.take('joined')
  assert.notEqual(e.token, f.token)
  // Prior consent covers new joins with expired credentials.
  assert.equal((await expired.take('approved')).auto, true); await phone.take('approved')
  assert.equal(phone.messages.some(msg => msg.type === 'join-request' && msg.participantId === e.participantId), false)
  phone.send({type: 'remove', participantId: e.participantId}); await expired.take('ended')
  assert.equal((await connect(`role=expert&room=${p.room}&token=${e.token}`).take('error')).code, 'REMOVED')
  console.log('PASS: Pending guests release seats silently on exit. Expired credentials allow fresh entry but removed credentials stay blocked')

  const creator = connect('role=expert&create=1', 'viewer-owner'), c = await creator.take('joined')
  const camera = connect(`role=phone&room=${c.room}`); await camera.take('joined'); await camera.take('join-request')
  await creator.close(); await barrier(camera)
  assert.equal(camera.messages.some(msg => msg.type === 'peer-left'), false)
  const visitors = []
  for (let i = 0; i < 3; i++) {
    const visitor = connect(`role=expert&room=${c.room}`); await visitor.take('joined'); await camera.take('join-request'); visitors.push(visitor)
  }
  assert.equal((await connect(`role=expert&room=${c.room}&token=${c.token}`).take('error')).code, 'ROOM_FULL')
  await visitors[0].close(); await barrier(camera)
  const recovered = connect(`role=expert&room=${c.room}&token=${c.token}`), r = await recovered.take('joined')
  assert.equal(r.isCreator, true); assert.equal(r.participantId, c.participantId)
  await approve(camera, recovered, r)
  console.log('PASS: Offline unapproved creators free a seat and retain ownership without bypassing capacity on return')

  // Repeated recreation must not exhaust the quota for either creator role.
  for (const role of ['phone', 'expert']) {
    let last
    for (let i = 0; i < 5; i++) {
      const owner = connect(role === 'phone' ? 'role=phone' : 'role=expert&create=1', `empty-${role}`)
      const joined = await owner.take('joined')
      if (last) assert.equal(service.rooms.has(last), false)
      assert.equal([...service.rooms.values()].filter(room => room.createdById === `empty-${role}`).length, 1)
      await owner.close(); last = joined.room
    }
  }
  // An activated room, even with everybody disconnected, remains recoverable.
  await phone.close()
  const next = connect('role=phone', 'owner'); await next.take('joined')
  assert.equal(service.rooms.has(p.room), true)
  // An online invitee protects a waiting room even while its creator is away.
  const waiting = connect('role=expert&create=1', 'waiting-owner'), w = await waiting.take('joined')
  const invitee = connect(`role=phone&room=${w.room}`); await invitee.take('joined')
  await waiting.close(); await barrier(invitee)
  await connect('role=expert&create=1', 'waiting-owner').take('joined')
  assert.equal(service.rooms.has(w.room), true)
  assert.equal(service.rooms.has(c.room), true, 'Other accounts are unaffected')
  console.log('PASS: Repeated room creation reclaims only unused rooms and preserves active rooms, online invitees and other owners')

  // The creator can recover a seat from another tab.
  const host = connect('role=expert&create=1', 'host'), h = await host.take('joined')
  const cam = connect(`role=phone&room=${h.room}`); await cam.take('joined')
  await approve(cam, host, h)
  const guest = connect(`role=expert&room=${h.room}`), g = await guest.take('joined')
  // Host approval covers later viewers.
  assert.equal((await guest.take('approved')).auto, true); await cam.take('approved')
  guest.send({type: 'end-room'}); await barrier(guest)
  assert.equal(service.rooms.has(h.room), true, 'Only the creator ends a room')
  guest.send({type: 'leave'})
  const left = await cam.take('peer-left')
  assert.equal(left.from, g.participantId); assert.equal(left.left, true)
  assert.equal(service.rooms.get(h.room).viewers.has(g.participantId), false, 'Leaving frees the seat at once')
  await host.close(); await cam.take('peer-left')
  const tab = connect(`role=expert&room=${h.room}`, 'host'), t = await tab.take('joined')
  assert.equal(t.isCreator, true); assert.equal(t.participantId, h.participantId)
  assert.equal((await tab.take('approved')).resumed, true); await cam.take('approved')
  const other = connect(`role=expert&room=${h.room}`, 'someone'), o = await other.take('joined')
  assert.equal(o.isCreator, false); assert.equal((await other.take('approved')).auto, true)
  tab.send({type: 'end-room'})
  for (const peer of [cam, tab, other]) assert.equal((await peer.take('ended')).code, 'OWNER_ENDED')
  assert.equal(service.rooms.has(h.room), false)

  const host2 = connect('role=expert&create=1', 'host2'), h2 = await host2.take('joined')
  const cam2 = connect(`role=phone&room=${h2.room}`); await cam2.take('joined')
  await approve(cam2, host2, h2)
  cam2.send({type: 'remove', participantId: h2.participantId}); await host2.take('ended')
  assert.equal((await connect(`role=expert&room=${h2.room}`, 'host2').take('error')).code, 'REMOVED', 'Removal also binds the account')

  const ph = connect('role=phone', 'phone-owner'), pj = await ph.take('joined')
  await ph.close()
  const ph2 = connect(`role=phone&room=${pj.room}`, 'phone-owner')
  assert.equal((await ph2.take('joined')).token, pj.token, 'The phone owner resumes without the stored token')
  assert.equal((await connect(`role=phone&room=${pj.room}`, 'stranger').take('error')).code, 'ROLE_TAKEN')

  // The new tab takes over. The old tab must stop reconnecting.
  const firstTab = connect('role=expert&create=1', 'two-tabs'), ft = await firstTab.take('joined')
  const secondTab = connect(`role=expert&room=${ft.room}`, 'two-tabs')
  assert.equal((await secondTab.take('joined')).participantId, ft.participantId)
  assert.equal((await firstTab.take('ended')).code, 'REPLACED')

  // Reopening the invite restores the camera and resets consent.
  const inviter = connect('role=expert&create=1', 'inviter'), iv = await inviter.take('joined')
  const oldCamera = connect(`role=phone&room=${iv.room}`), oc = await oldCamera.take('joined')
  await approve(oldCamera, inviter, iv)
  await oldCamera.close(); await inviter.take('peer-left')
  const newCamera = connect(`role=phone&room=${iv.room}`), nc = await newCamera.take('joined')
  assert.notEqual(nc.token, oc.token)
  assert.equal((await newCamera.take('join-request')).participantId, iv.participantId)
  await barrier(inviter)
  assert.equal(inviter.messages.some(msg => msg.type === 'approved'), false, 'A new camera page must not share before it agrees')
  await inviter.take('peer-arrived')
  newCamera.send({type: 'approve', participantId: iv.participantId})
  await inviter.take('approved'); await newCamera.take('approved')
  assert.equal((await connect(`role=phone&room=${iv.room}&token=${oc.token}`).take('error')).code, 'ROLE_TAKEN')

  const api = createServer(createApiHandler({accounts, roomServer: service}))
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  try {
    const call = (path, user, method = 'GET') => fetch(`http://127.0.0.1:${api.address().port}${path}`, {method,
      headers: {...(user ? {Cookie: `ph_session=${user}`} : {}), ...(method === 'POST' ? {'Content-Type': 'application/json'} : {})},
      body: method === 'POST' ? '{}' : undefined})
    assert.deepEqual(await (await call('/api/health')).json(), {ok: true}, 'Health needs no session')
    assert.equal((await call('/api/rooms/mine')).status, 401)
    assert.deepEqual((await (await call('/api/rooms/mine', 'phone-owner')).json()).rooms.map(room => room.code), [pj.room])
    assert.equal((await call(`/api/rooms/${pj.room}/end`, 'stranger', 'POST')).status, 404)
    assert.equal((await call(`/api/rooms/${pj.room}/end`, 'phone-owner', 'POST')).status, 200)
    assert.equal((await ph2.take('ended')).code, 'OWNER_ENDED')
    assert.deepEqual((await (await call('/api/rooms/mine', 'phone-owner')).json()).rooms, [])
  } finally { await new Promise(resolve => api.close(resolve)) }
  console.log('PASS: Seat release, creator recovery, tab takeover, account removal, camera handoff with renewed consent and owner-only room management')
} finally {
  await Promise.all(clients.map(client => client.close()))
  service.close(); await new Promise(resolve => server.close(resolve))
}
