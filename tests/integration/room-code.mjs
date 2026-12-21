import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {WebSocket} from 'ws'
import {createRoomServer} from '../../server/rooms.js'
import {createApiHandler} from '../../server/api.js'

let now = 1_000_000
const previousTrust = process.env.TRUST_PROXY
process.env.TRUST_PROXY = '1'
const accounts = {userFor: token => token ? {id: token, username: token, mustChangePassword: token === 'restricted'} : null}
const rooms = createRoomServer({accounts, iceServers: () => [], now: () => now})
const server = createServer(createApiHandler({accounts, roomServer: rooms}))
server.on('upgrade', rooms.upgrade)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`, clients = []
let missing
async function lookup(code, address = '198.51.100.1', user, method = 'GET') {
  const response = await fetch(`${base}/api/rooms/${code}/lookup`, {method,
    headers: {'X-Forwarded-For': `203.0.113.1, ${address}`, ...(user ? {Cookie: `ph_session=${user}`} : {})}})
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return {status: response.status, body: await response.json()}
}
function socket(query, user, address = '198.51.100.1') {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?${query}`, {
    headers: {'X-Forwarded-For': `203.0.113.2, ${address}`, ...(user ? {Cookie: `ph_session=${user}`} : {})}})
  clients.push(ws)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(data.toString())))
  return {ws,
    async take(type) {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const at = messages.findIndex(msg => msg.type === type)
        if (at >= 0) return messages.splice(at, 1)[0]
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`No ${type}: ${JSON.stringify(messages)}`)
    },
    async close() { if (ws.readyState !== WebSocket.CLOSED) await new Promise(resolve => { ws.once('close', resolve); ws.close() }) },
  }
}
async function barrier(peer) { peer.ws.send(JSON.stringify({type: 'ping'})); await peer.take('pong') }
try {
  const phone = socket('role=phone', 'phone-owner'), p = await phone.take('joined')
  const host = socket('role=expert&create=1', 'computer-owner'), h = await host.take('joined')
  missing = ['222222', '333333', '444444'].find(code => !rooms.rooms.has(code))
  assert.deepEqual(await lookup(p.room), {status: 200, body: {room: p.room, camera: 'taken'}})
  assert.deepEqual(await lookup(p.room, undefined, 'phone-owner'), {status: 200, body: {room: p.room, camera: 'taken'}})
  assert.deepEqual(await lookup(h.room.toLowerCase()), {status: 200, body: {room: h.room, camera: 'open'}})
  assert.equal(rooms.rooms.get(h.room).phone, null, 'Looking up a room must not reserve its camera')
  const camera = socket(`role=phone&room=${h.room}`); await camera.take('joined')
  assert.deepEqual(await lookup(h.room), {status: 200, body: {room: h.room, camera: 'taken'}})
  await camera.close(); await barrier(host)
  assert.deepEqual(await lookup(h.room), {status: 200, body: {room: h.room, camera: 'open'}})
  const reopened = socket(`role=phone&room=${h.room}`); await reopened.take('joined')
  assert.equal((await lookup(h.room)).body.camera, 'taken')
  await reopened.close(); await barrier(host)
  await phone.close()
  assert.deepEqual(await lookup(p.room, undefined, 'phone-owner'), {status: 200, body: {room: p.room, camera: 'open'}})
  for (const user of [undefined, 'someone-else']) assert.deepEqual(await lookup(p.room, undefined, user), {status: 200, body: {room: p.room, camera: 'taken'}})
  console.log('PASS: Room lookup returns only the code and camera status, including reconnect and owner-only reclaim cases')

  const address = '198.51.100.2'
  for (let n = 0; n < 12; n++) for (const code of ['', 'ABC', 'ABC2345', 'AB01CD', 'AB-234']) {
    assert.deepEqual(await lookup(code, address), {status: 400, body: {error: 'A room code is 6 letters or digits. Please check it'}})
  }
  for (const method of ['POST', 'PUT', 'DELETE']) assert.deepEqual(await lookup(h.room, address, undefined, method), {status: 405, body: {error: 'Method not allowed'}})
  assert.deepEqual(await lookup(h.room, address, 'restricted'), {status: 403, body: {error: 'Please set a new password first'}})
  for (let attempt = 1; attempt <= 10; attempt++) {
    assert.deepEqual(await lookup(missing, address), {status: attempt < 10 ? 404 : 429,
      body: {error: attempt < 10 ? 'The room doesn’t exist or the invite expired' : 'Too many attempts. Please try again later'}})
  }
  assert.equal((await lookup(h.room, address)).status, 429)
  assert.equal((await lookup(h.room, '198.51.100.3')).status, 200, 'A different proxy-resolved IP has its own counter')
  console.log('PASS: Case handling, invalid input, 405 and 403 responses, and per-IP lockout on the tenth failed lookup')

  const sharedAddress = '198.51.100.4'
  for (let i = 0; i < 9; i++) assert.equal((await lookup(missing, sharedAddress)).status, 404)
  assert.equal((await socket(`role=expert&room=${missing}`, null, sharedAddress).take('error')).code, 'TOO_MANY_ATTEMPTS')
  assert.equal((await lookup(h.room, sharedAddress)).status, 429)
  const reverseAddress = '198.51.100.5'
  for (let i = 0; i < 9; i++) assert.equal((await socket(`role=expert&room=${missing}`, null, reverseAddress).take('error')).code, 'ROOM_NOT_FOUND')
  assert.equal((await lookup(missing, reverseAddress)).status, 429)
  const resetAddress = '198.51.100.6'
  for (let i = 0; i < 9; i++) assert.equal((await lookup(missing, resetAddress)).status, 404)
  assert.equal((await lookup(h.room, resetAddress)).status, 200)
  for (let i = 0; i < 9; i++) assert.equal((await socket(`role=expert&room=${missing}`, null, resetAddress).take('error')).code, 'ROOM_NOT_FOUND')
  assert.equal((await lookup(missing, resetAddress)).status, 429)
  now += 600_001
  assert.equal((await lookup(h.room, sharedAddress)).status, 200)
  console.log('PASS: HTTP and WebSocket joins share failure counts. Successful lookup or ten minutes clears the lockout')

  rooms.endRoom(h.room, 'The host ended the room')
  assert.deepEqual(await lookup(h.room), {status: 404, body: {error: 'The room doesn’t exist or the invite expired'}})
  const expiring = socket('role=expert&create=1', 'expiring-owner'), e = await expiring.take('joined')
  now += 900_001
  assert.deepEqual(await lookup(e.room), {status: 404, body: {error: 'The room doesn’t exist or the invite expired'}})
  assert.equal((await expiring.take('ended')).code, 'ROOM_EXPIRED')
  assert.equal(rooms.rooms.has(e.room), false)
  const reconnecting = socket('role=expert&create=1', 'reconnect-owner'), r = await reconnecting.take('joined')
  const away = socket(`role=phone&room=${r.room}`); await away.take('joined')
  away.ws.send(JSON.stringify({type: 'approve', participantId: r.participantId})); await reconnecting.take('approved'); await away.take('approved')
  await away.close(); await reconnecting.take('peer-left')
  now += 300_001
  assert.equal((await lookup(r.room)).status, 404)
  assert.equal((await reconnecting.take('ended')).code, 'ROOM_EXPIRED')
  console.log('PASS: Ended rooms and expired invites or camera recovery windows return 404 and trigger cleanup and notifications')
} finally {
  await Promise.all(clients.map(ws => ws.readyState === WebSocket.CLOSED ? undefined : new Promise(resolve => { ws.once('close', resolve); ws.close() })))
  rooms.close(); await new Promise(resolve => server.close(resolve))
  if (previousTrust === undefined) delete process.env.TRUST_PROXY
  else process.env.TRUST_PROXY = previousTrust
}
