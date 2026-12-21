import assert from 'node:assert/strict'
import WebSocket from 'ws'
import {createServer} from 'node:http'
import {registerCookie} from '../helpers/account.mjs'
import {createRoomAttempts} from '../../server/room-attempts.js'
import {createRoomServer} from '../../server/rooms.js'

const origin = (process.env.BASE_URL || 'http://127.0.0.1:5173').replace(/^http/, 'ws')
const {cookie} = await registerCookie(origin)
let targetOrigin = origin
let fixture, fixtureServer

function connect(query, localAddress) {
  const ws = new WebSocket(`${targetOrigin}/ws?${query}`, {localAddress, ...(query.includes('create=1') ? {headers: {Cookie: cookie}} : {})})
  const queue = []
  const waiters = []
  ws.on('message', data => {
    const message = JSON.parse(data.toString())
    if (['participants', 'annotation-lock', 'release-annotation'].includes(message.type)) return
    if (waiters.length) waiters.shift()(message)
    else queue.push(message)
  })
  return {
    ws,
    next: () => queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for room message')), 5000)
      waiters.push(message => { clearTimeout(timeout); resolve(message) })
    }),
  }
}

const expert = connect('role=expert&create=1')
const clients = [expert]
try {
  const created = await expert.next()
  assert.equal(created.type, 'joined')
  const phone = connect(`role=phone&room=${created.room}`)
  clients.push(phone)
  assert.equal((await phone.next()).room, created.room)
  assert.equal((await phone.next()).type, 'join-request')
  assert.equal((await expert.next()).type, 'peer-arrived')
  phone.ws.send(JSON.stringify({type: 'approve', participantId: created.participantId}))
  assert.equal((await expert.next()).type, 'approved')
  assert.equal((await phone.next()).type, 'approved')

  const invalid = connect('role=phone&room=ZZZZZZ')
  clients.push(invalid)
  const error = await invalid.next()
  assert.equal(error.type, 'error')
  assert.match(error.message, /doesn’t exist|expired/)
  // A fresh instance of the production protocol prevents previous suite runs' locks leaking in.
  fixture = createRoomServer({accounts: {userFor: token => token === cookie.split('=')[1] ? {username: 'test'} : null}, iceServers: () => []})
  fixtureServer = createServer((req, res) => res.end())
  fixtureServer.on('upgrade', fixture.upgrade)
  await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve))
  targetOrigin = `ws://127.0.0.1:${fixtureServer.address().port}`
  const address = '127.0.0.2'
  async function attempt(query) {
    const client = connect(query, address)
    clients.push(client)
    return client.next()
  }
  const expiredOwner = connect('role=expert&create=1'); clients.push(expiredOwner)
  const expiredCode = (await expiredOwner.next()).room
  fixture.rooms.get(expiredCode).expiresAt = Date.now() - 1
  assert.equal((await attempt(`role=phone&room=${expiredCode}`)).message, 'The room doesn’t exist or the invite expired')
  for (let i = 0; i < 8; i++) assert.equal((await attempt('role=phone&room=ZZZZZZ')).message, 'The room doesn’t exist or the invite expired')
  const resetRoom = connect('role=expert&create=1'); clients.push(resetRoom)
  const resetCode = (await resetRoom.next()).room
  assert.equal((await attempt(`role=phone&room=${resetCode}`)).type, 'joined', 'Successful joining resets previous guesses')
  for (let i = 0; i < 9; i++) assert.equal((await attempt('role=expert&room=ZZZZZZ')).message, 'The room doesn’t exist or the invite expired')
  assert.equal((await attempt('role=phone&room=ZZZZZZ')).message, 'Too many attempts. Please try again later')
  assert.equal((await attempt(`role=expert&room=${resetCode}`)).message, 'Too many attempts. Please try again later', 'Lock blocks valid codes too')
  const unaffected = connect('role=expert&create=1', '127.0.0.3'); clients.push(unaffected)
  assert.equal((await unaffected.next()).type, 'joined', 'Other addresses remain unaffected')

  let now = 0
  const guesses = createRoomAttempts(() => now)
  for (let i = 0; i < 10; i++) guesses.fail('expiry')
  now = 599_999
  assert.equal(guesses.blocked('expiry'), true)
  now++
  guesses.prune()
  assert.equal(guesses.blocked('expiry'), false, 'Lock expires after exactly ten minutes')
  assert.equal(guesses.fail('expiry'), false)
  guesses.reset('expiry')
  for (let i = 0; i < 9; i++) assert.equal(guesses.fail('expiry'), false)
  console.log('PASS: invited phone joins the correct room; invalid room is rejected')
  console.log('PASS: Ten failed joins lock the IP. Success resets the counter and periodic cleanup removes expired entries after ten minutes')
} finally {
  clients.forEach(client => client.ws.close())
  fixture?.close()
  if (fixtureServer) await new Promise(resolve => fixtureServer.close(resolve))
}
