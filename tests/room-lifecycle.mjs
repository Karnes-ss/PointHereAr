import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createRoomServer} from '../server/rooms.js'
import {roomSocket} from './helpers/socket.mjs'

let now = 1_000_000
const service = createRoomServer({accounts: {userFor: token => token ? {id: token, username: token} : null},
  iceServers: () => [], now: () => now, reconnectLifetimeMs: 300_000})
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
  assert.equal(expired.messages.some(msg => msg.type === 'approved'), false)
  await approve(phone, expired, e)
  phone.send({type: 'remove', participantId: e.participantId}); await expired.take('ended')
  assert.equal((await connect(`role=expert&room=${p.room}&token=${e.token}`).take('error')).code, 'REMOVED')
  console.log('PASS: 待审批离开立即腾位且无断网通知、旧凭据重新审批、移出凭据仍被拒绝')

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
  console.log('PASS: 未审批的创建者离线不占名额、恢复不突破上限且保留创建者身份')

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
  console.log('PASS: 两种创建方式连续重建释放空房、保留已激活房间和在线受邀者、不清理他人房间')
} finally {
  await Promise.all(clients.map(client => client.close()))
  service.close(); await new Promise(resolve => server.close(resolve))
}
