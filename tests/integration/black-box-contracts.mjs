import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {roomSocket} from '../helpers/socket.mjs'

// Only public HTTP/WebSocket contracts; no business imports or database access.
const base = process.env.BASE_URL || 'http://127.0.0.1:5173'
const name = () => `b${randomBytes(7).toString('hex')}`
const password = 'ContractTest2026'
async function api(path, body, cookie, method = 'POST') {
  const response = await fetch(`${base}${path}`, {method, headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})},
    ...(method === 'GET' ? {} : {body: JSON.stringify(body)})})
  return {status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0]}
}
async function register(username = name(), secret = password) {
  const result = await api('/api/register', {username, password: secret})
  assert.equal(result.status, 201)
  return {...result, username, password: secret}
}

for (const [label, alphabet] of [['letters', 'abcdefghijklmnopqrstuvwxyz'], ['digits', '0123456789']]) {
  test(`BC-U-${label}: accepted username character class`, async () => {
    const username = [...randomBytes(12)].map(value => alphabet[value % alphabet.length]).join('')
    await register(username)
    assert.equal((await api('/api/login', {username, password})).status, 200)
  })
}

for (const length of [3, 4, 20, 21]) test(`BC-U${length}: username length ${length}`, async () => {
  const username = length === 4 ? randomBytes(2).toString('hex') : name().padEnd(length, 'a').slice(0, length)
  const result = await api('/api/register', {username, password})
  assert.equal(result.status, [4, 20].includes(length) ? 201 : 400)
  if (result.status === 201) assert.equal((await api('/api/login', {username, password})).status, 200)
})
for (const [label, username] of Object.entries({empty: '', spaces: '    ', chinese: '\u6d4b\u8bd5\u7528\u6237', underscore: 'a_bcde', hyphen: 'a-bcde', punctuation: 'abcd!', emoji: 'abcd😀', internalSpace: 'ab cd'})) {
  test(`BC-U-${label}: reject invalid username`, async () => assert.equal((await api('/api/register', {username, password})).status, 400))
}
for (const length of [7, 8, 128, 129]) test(`BC-P${length}: password registration boundary`, async () => {
  const username = name(), secret = 'x'.repeat(length)
  const result = await api('/api/register', {username, password: secret})
  assert.equal(result.status, [8, 128].includes(length) ? 201 : 400)
  if (result.status === 201) assert.equal((await api('/api/login', {username, password: secret})).status, 200)
})
for (const [label, secret] of [['symbols', 'Aa !@#$%^123'], ['unicode', '\u5bc6\u7801\u6d4b\u8bd5abcd😀'], ['spaces', '  secret  ']]) {
  test(`BC-P-${label}: accepted password survives login roundtrip`, async () => {
    const account = await register(undefined, secret)
    assert.equal((await api('/api/login', {username: account.username, password: secret})).status, 200)
  })
}
test('BC-CASE: case-insensitive login and duplicate registration', async () => {
  const account = await register()
  assert.equal((await api('/api/login', {username: account.username.toUpperCase(), password})).status, 200)
  assert.equal((await api('/api/register', {username: account.username.toUpperCase(), password})).status, 409)
})
test('BC-REGISTER-RACE: concurrent same-name registration creates only one account', async () => {
  const username = name()
  const results = await Promise.all([api('/api/register', {username, password}), api('/api/register', {username, password})])
  assert.deepEqual(results.map(x => x.status).sort(), [201, 409])
  assert.equal((await api('/api/login', {username, password})).status, 200)
})
for (const [label, raw, type, expected] of [['broken-json', '{', 'application/json', 400], ['null', 'null', 'application/json', 400], ['array', '[]', 'application/json', 400], ['missing-fields', '{}', 'application/json', 400], ['wrong-content-type', '{}', 'text/plain', 415]]) {
  test(`BC-JSON-${label}: malformed request cannot create a session`, async () => {
    const response = await fetch(`${base}/api/register`, {method: 'POST', headers: {'Content-Type': type}, body: raw})
    assert.equal(response.status, expected)
    assert.equal(response.headers.get('set-cookie'), null)
  })
}
test('BC-CHANGE: password change boundaries preserve or revoke other sessions correctly', async () => {
  let account = await register(), cookie = account.cookie, current = password
  for (const length of [7, 8, 128, 129]) {
    const other = await api('/api/login', {username: account.username, password: current})
    const secret = 'n'.repeat(length)
    const changed = await api('/api/account/password', {currentPassword: current, newPassword: secret}, cookie)
    const valid = [8, 128].includes(length)
    assert.equal(changed.status, valid ? 200 : 400)
    assert.equal(Boolean((await api('/api/me', undefined, other.cookie, 'GET')).data.user), !valid)
    if (valid) { cookie = changed.cookie; current = secret }
    assert.equal((await api('/api/login', {username: account.username, password: current})).status, 200)
  }
})
test('BC-SESSION: logout revokes only current session; forged cookie has no privileges', async () => {
  const account = await register()
  const second = await api('/api/login', {username: account.username, password})
  assert.equal((await api('/api/logout', {}, account.cookie)).status, 200)
  assert.equal((await api('/api/me', undefined, account.cookie, 'GET')).data.user, null)
  assert.equal((await api('/api/me', undefined, second.cookie, 'GET')).data.user.username, account.username)
  assert.equal((await api('/api/rooms/mine', undefined, 'ph_session=forged', 'GET')).status, 401)
  assert.equal((await api('/api/admin/users', undefined, second.cookie, 'GET')).status, 403)
})

test('BC-ROOM-LIMIT: concurrent creation cannot exceed three active rooms', {timeout: 15000}, async () => {
  const account = await register(), rooms = []
  const peers = Array.from({length: 4}, () => roomSocket(base.replace(/^http/, 'ws'), 'role=phone', account.cookie))
  try {
    const results = await Promise.all(peers.map(async peer => {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const result = peer.messages.find(m => ['joined', 'error'].includes(m.type))
        if (result) { if (result.type === 'joined') rooms.push(result.room); return result }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error('Missing concurrent creation response')
    }))
    assert.equal(results.filter(r => r.type === 'joined').length, 3)
    assert.equal(results.find(r => r.type === 'error').code, 'ROOM_LIMIT')
    const list = await api('/api/rooms/mine', undefined, account.cookie, 'GET')
    assert.equal(list.data.rooms.length, 3)
    assert.equal((await api(`/api/rooms/${rooms[0]}/end`, {}, account.cookie)).status, 200)
    const replacement = roomSocket(base.replace(/^http/, 'ws'), 'role=phone', account.cookie)
    peers.push(replacement)
    rooms.push((await replacement.take('joined')).room)
    assert.equal((await api('/api/rooms/mine', undefined, account.cookie, 'GET')).data.rooms.length, 3)
  } finally {
    for (const room of rooms) await api(`/api/rooms/${room}/end`, {}, account.cookie)
    await Promise.all(peers.map(peer => peer.close()))
  }
})

test('BC-ROOM-RACES: last seat, annotation contention, removal, end while disconnected', {timeout: 30000}, async () => {
  const account = await register(), clients = []
  const connect = (query, cookie) => { const peer = roomSocket(base.replace(/^http/, 'ws'), query, cookie); clients.push(peer); return peer }
  const barrier = async peer => { peer.send({type: 'ping'}); await peer.take('pong') }
  const first = async peer => {
    const until = Date.now() + 5000
    while (Date.now() < until) {
      const i = peer.messages.findIndex(m => ['joined', 'error'].includes(m.type))
      if (i >= 0) return peer.messages.splice(i, 1)[0]
      await new Promise(r => setTimeout(r, 10))
    }
    throw new Error('No join result')
  }
  let room
  try {
    const phone = connect('role=phone', account.cookie), p = await phone.take('joined'); room = p.room
    phone.send({type: 'join-policy', askEach: true}); await barrier(phone)
    const viewers = []
    for (let i = 0; i < 2; i++) {
      const peer = connect(`role=expert&room=${room}`), info = await peer.take('joined')
      await phone.take('join-request'); phone.send({type: 'approve', participantId: info.participantId})
      await peer.take('approved'); await phone.take('approved'); viewers.push({peer, info})
    }
    const racing = [connect(`role=expert&room=${room}`), connect(`role=expert&room=${room}`)]
    const result = await Promise.all(racing.map(first))
    assert.equal(result.filter(x => x.type === 'joined').length, 1)
    assert.equal(result.find(x => x.type === 'error').code, 'ROOM_FULL')
    await phone.take('join-request')
    const [a, b] = viewers
    phone.messages.length = a.peer.messages.length = b.peer.messages.length = 0
    a.peer.send({type: 'freeze-request', id: 'race-a'}); b.peer.send({type: 'freeze-request', id: 'race-b'})
    await barrier(a.peer); await barrier(b.peer); await barrier(phone)
    const granted = phone.messages.filter(m => m.type === 'freeze-request')
    assert.equal(granted.length, 1)
    const winner = viewers.find(v => v.info.participantId === granted[0].from)
    const loser = viewers.find(v => v !== winner)
    assert.equal((await loser.peer.take('annotation-busy')).holder, winner.info.participantId)
    phone.send({type: 'remove', participantId: winner.info.participantId})
    assert.equal((await winner.peer.take('ended')).code, 'REMOVED')
    assert.equal((await connect(`role=expert&room=${room}&token=${winner.info.token}`).take('error')).code, 'REMOVED')
    phone.messages.length = 0
    loser.peer.send({type: 'freeze-request', id: 'after-removal'})
    assert.equal((await phone.take('freeze-request')).id, 'after-removal')
    await loser.peer.close(); await barrier(phone)
    assert.equal((await api(`/api/rooms/${room}/end`, {}, account.cookie)).status, 200)
    assert.equal((await connect(`role=expert&room=${room}&token=${loser.info.token}`).take('error')).code, 'ROOM_NOT_FOUND')
    assert.equal((await api(`/api/rooms/${room}/end`, {}, account.cookie)).status, 404)
  } finally {
    if (room) await api(`/api/rooms/${room}/end`, {}, account.cookie)
    await Promise.all(clients.map(peer => peer.close()))
  }
})
