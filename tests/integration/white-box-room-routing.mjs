import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {syncBuiltinESMExports} from 'node:module'
import {createServer} from 'node:http'
import {createRoomServer} from '../../server/rooms.js'
import {participant} from '../../server/room-model.js'
import {roomSocket} from '../helpers/socket.mjs'

for (const key of ['maxRoomsPerUser', 'maxViewers', 'annotationIdleMs']) test(`WT01/${key}: configuration rejects non-positive/non-integer values`, () => {
  for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createRoomServer({accounts: {}, iceServers: () => [], [key]: value}), /positive integer/)
  }
})

test('WT02: room-code collision retries; replaced socket cannot end or mutate the room', async t => {
  const original = crypto.randomBytes
  let codeCalls = 0
  crypto.randomBytes = size => size === 6 ? Buffer.alloc(6, codeCalls++ < 2 ? 0 : 1) : original(size)
  syncBuiltinESMExports()
  const service = createRoomServer({accounts: {userFor: token => token ? {id: token, username: token} : null}, iceServers: () => []})
  const server = createServer((req, res) => res.end())
  const clients = []
  server.on('upgrade', service.upgrade)
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const connect = query => { const c = roomSocket(`ws://127.0.0.1:${server.address().port}`, query, 'ph_session=owner'); clients.push(c); return c }
    const first = connect('role=phone'), info = await first.take('joined')
    assert.equal(info.room, 'AAAAAA')
    const second = connect('role=phone'); assert.equal((await second.take('joined')).room, 'BBBBBB')
    assert.equal(codeCalls, 3)
    const room = service.rooms.get(info.room), old = room.phone.ws
    const replacement = connect(`role=phone&room=${info.room}&token=${info.token}`)
    await replacement.take('joined'); await first.take('ended')
    old.emit('message', Buffer.from(JSON.stringify({type: 'end-room'})))
    old.emit('close')
    assert.equal(service.rooms.get(info.room), room)
    assert.notEqual(room.phone.ws, old)
    replacement.send({type: 'ping'}); await replacement.take('pong')
  } finally {
    crypto.randomBytes = original; syncBuiltinESMExports()
    await Promise.all(clients.map(client => client.close()))
    service.close(); await new Promise(resolve => server.close(resolve))
  }
})

test('WT03: broadcast target cardinality with pending/offline/backpressured viewers', async t => {
  const service = createRoomServer({accounts: {userFor: () => ({id: 1, username: 'owner'})}, iceServers: () => []})
  const server = createServer((req, res) => res.end())
  server.on('upgrade', service.upgrade)
  let phone
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    phone = roomSocket(`ws://127.0.0.1:${server.address().port}`, 'role=phone', 'ph_session=owner')
    const info = await phone.take('joined'), room = service.rooms.get(info.room)
    const seen = new Map(), viewers = []
    for (const state of ['ready', 'ready2', 'ready3', 'pending', 'offline', 'backpressure']) {
      const p = participant(room, 'expert', null), messages = []
      Object.assign(p, {approved: state !== 'pending', approvedOnce: state !== 'pending', ws: {readyState: state === 'offline' ? 3 : 1,
        bufferedAmount: state === 'backpressure' ? 1 : 0, send: data => messages.push(JSON.parse(data)), close() {}}})
      room.viewers.set(p.id, p); viewers.push(p); seen.set(state, messages)
    }
    const dispatch = message => room.phone.ws.emit('message', Buffer.from(JSON.stringify(message)))
    const image = 'data:image/jpeg;base64,' + 'YQAB'.repeat(32_768)
    for (const targets of [[], viewers.slice(3).map(v => v.id), [viewers[0].id], viewers.map(v => v.id), undefined]) {
      for (const messages of seen.values()) messages.length = 0
      const wire = Buffer.from(JSON.stringify({type: 'fallback-frame', image, targets, from: 'forged'}))
      const stringify = t.mock.method(JSON, 'stringify')
      room.phone.ws.emit('message', wire)
      stringify.mock.restore()
      let delivered = 0
      for (const [index, state] of ['ready', 'ready2', 'ready3'].entries()) {
        const expected = targets === undefined || targets.includes(viewers[index].id)
        assert.equal(seen.get(state).length, Number(expected))
        if (expected) {
          delivered++
          assert.equal(seen.get(state)[0].from, 'phone')
          assert.equal(seen.get(state)[0].image, image)
        }
      }
      assert.equal(stringify.mock.callCount(), delivered ? 1 : 0, 'Serialize a preview once only if someone can receive it')
      for (const state of ['pending', 'offline', 'backpressure']) assert.equal(seen.get(state).length, 0)
    }
    dispatch({type: 'status', from: 'forged'})
    assert.equal(seen.get('backpressure').at(-1).type, 'status', 'Control messages bypass preview backpressure')
    assert.equal(seen.get('backpressure').at(-1).from, 'phone')
    assert.equal(seen.get('pending').length, 0)
    for (const image of [null, 'data:image/png;base64,x']) dispatch({type: 'fallback-frame', image})
    dispatch({type: 'fallback-frame', image: 'data:image/jpeg;base64,x', targets: 'invalid'})
    assert.equal(seen.get('ready').length, 2)
    room.viewers.clear()
    dispatch({type: 'status'})
  } finally {
    await phone?.close(); service.close(); await new Promise(resolve => server.close(resolve))
  }
})
