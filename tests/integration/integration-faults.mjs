import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {fixture, register, pair, password, barrier, sleep} from '../helpers/integration-server.mjs'

for (const operation of ['end', 'delete']) test(`N03-${operation}: terminal HTTP races approval, freeze and token recovery`, {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f)
  await f.accounts.createAdmin('AdminRace', password)
  const admin = await f.api('/api/login', null, {username: 'AdminRace', password})
  const {phone, viewer, p, v} = await pair(f, owner.cookie)
  phone.send({type: 'join-policy', askEach: true}); await barrier(phone)
  const pending = f.socket(`role=expert&room=${p.room}`), pj = await pending.take('joined')
  await phone.take('join-request')
  const recovered = f.socket(`role=expert&room=${p.room}&token=${v.token}`)
  phone.send({type: 'approve', participantId: pj.participantId})
  viewer.send({type: 'freeze-request', id: 'at-end'})
  const ended = await f.api(operation === 'end' ? `/api/admin/rooms/${p.room}/end` : '/api/account/delete',
    operation === 'end' ? admin.cookie : owner.cookie, operation === 'end' ? {} : {password})
  assert.equal(ended.status, 200)
  const until = Date.now() + 5000
  while (!recovered.messages.some(m => ['joined', 'error'].includes(m.type)) && Date.now() < until) await sleep(10)
  const recovery = recovered.messages.find(m => ['joined', 'error'].includes(m.type))
  assert.ok(recovery)
  if (recovery.type === 'error') assert.equal(recovery.code, 'ROOM_NOT_FOUND')
  else assert.equal((await recovered.take('ended')).code, operation === 'end' ? 'ADMIN_ENDED' : 'ACCOUNT_DELETED')
  for (const peer of [phone, pending]) assert.equal((await peer.take('ended')).code, operation === 'end' ? 'ADMIN_ENDED' : 'ACCOUNT_DELETED')
  assert.equal(f.rooms.rooms.has(p.room), false)
  assert.equal((await f.socket(`role=expert&room=${p.room}&token=${v.token}`).take('error')).code, 'ROOM_NOT_FOUND')
  const fresh = await register(f), unaffected = await pair(f, fresh.cookie)
  await barrier(unaffected.phone, unaffected.viewer)
  assert.equal(unaffected.phone.messages.some(m => m.id === 'at-end'), false)
  assert.deepEqual((await f.api('/api/admin/rooms', admin.cookie)).body.rooms.map(r => r.code), [unaffected.p.room])
})

for (const operation of ['register', 'password', 'delete']) test(`N06-${operation}: SQLite abort rolls back account/session state and allows retry`, {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f), live = await pair(f, owner.cookie)
  const db = new DatabaseSync(f.file); t.after(() => db.close())
  const snapshot = () => JSON.stringify({users: db.prepare('SELECT * FROM users ORDER BY id').all(), sessions: db.prepare('SELECT * FROM sessions ORDER BY token_hash').all()})
  const before = snapshot()
  // Database-level failure after earlier transaction writes, not a mocked API error.
  db.exec(operation === 'delete'
    ? "CREATE TRIGGER injected_failure BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END"
    : "CREATE TRIGGER injected_failure BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END")
  const path = operation === 'register' ? '/api/register' : `/api/account/${operation}`
  const body = operation === 'register' ? {username: 'NewUserFault', password} : operation === 'password' ? {currentPassword: password, newPassword: 'NewIntegration2026!'} : {password}
  const failed = await f.api(path, owner.cookie, body)
  assert.equal(failed.status, 500)
  assert.doesNotMatch(JSON.stringify(failed.body), /sqlite|injected|trigger|accounts\.db/i)
  assert.equal(snapshot(), before, 'Failure must roll back every account/session write')
  await barrier(live.phone, live.viewer)
  assert.equal(f.rooms.rooms.has(live.p.room), true)
  db.exec('DROP TRIGGER injected_failure')
  const retried = await f.api(path, owner.cookie, body)
  assert.equal(retried.status, operation === 'register' ? 201 : 200)
  if (operation === 'delete') assert.equal((await live.viewer.take('ended')).code, 'ACCOUNT_DELETED')
  else assert.ok(retried.cookie)
})

test('N06-lock: actual SQLite writer contention returns generic error and recovers', {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f), db = new DatabaseSync(f.file)
  t.after(() => db.close())
  db.exec('BEGIN IMMEDIATE')
  try {
    const failed = await f.api('/api/account/password', owner.cookie, {currentPassword: password, newPassword: 'LockIntegration2026!'})
    assert.equal(failed.status, 500)
    assert.doesNotMatch(JSON.stringify(failed.body), /locked|SQLITE|accounts\.db/)
  } finally { db.exec('ROLLBACK') }
  assert.equal((await f.api('/api/me', owner.cookie)).body.user.username, owner.username)
  assert.equal((await f.api('/api/login', null, {username: owner.username, password})).status, 200)
  assert.equal((await f.api('/api/account/password', owner.cookie, {currentPassword: password, newPassword: 'LockIntegration2026!'})).status, 200)
})

test('N06-insert-error: failed user storage must not be reported as duplicate username', async t => {
  const f = await fixture(t), db = new DatabaseSync(f.file)
  t.after(() => db.close())
  db.exec("CREATE TRIGGER injected_user_failure BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT, 'injected disk write failure'); END")
  const failed = await f.api('/api/register', null, {username: 'NeverExisted', password})
  console.log('user insert storage failure HTTP:', failed.status, failed.body)
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0)
  db.exec('DROP TRIGGER injected_user_failure')
  assert.equal((await f.api('/api/register', null, {username: 'NeverExisted', password})).status, 201)
  assert.equal(failed.status, 500, 'Non-unique database failure must not tell user that their username is taken')
})

test('N06-readonly: SQLite query-only connection preserves state until writes are restored', async t => {
  const prepare = DatabaseSync.prototype.prepare
  let database
  const capture = t.mock.method(DatabaseSync.prototype, 'prepare', function (...args) {
    database = this
    return prepare.apply(this, args)
  })
  const f = await fixture(t)
  capture.mock.restore()
  const owner = await register(f), live = await pair(f, owner.cookie)
  database.exec('PRAGMA query_only=ON')
  try {
    for (const [path, body] of [
      ['/api/register', {username: 'ReadOnlyUser', password}],
      ['/api/account/password', {currentPassword: password, newPassword: 'ReadOnlyNew2026!'}],
      ['/api/account/delete', {password}],
    ]) {
      const response = await f.api(path, owner.cookie, body)
      assert.equal(response.status, 500, path)
      assert.doesNotMatch(JSON.stringify(response.body), /readonly|SQLITE|accounts\.db/i)
    }
    assert.equal((await f.api('/api/me', owner.cookie)).body.user.username, owner.username)
    assert.equal(database.prepare('SELECT count(*) AS n FROM users').get().n, 1)
    await barrier(live.phone, live.viewer)
  } finally { database.exec('PRAGMA query_only=OFF') }
  assert.equal((await f.api('/api/register', null, {username: 'ReadOnlyUser', password})).status, 201)
  assert.equal((await f.api('/api/account/password', owner.cookie, {currentPassword: password, newPassword: 'ReadOnlyNew2026!'})).status, 200)
})

test('N08-http: 4096-byte limit rejects request without changing session', async t => {
  const f = await fixture(t), owner = await register(f)
  const response = await fetch(`${f.base}/api/account/password`, {method: 'POST', headers: {'Content-Type': 'application/json', Cookie: owner.cookie},
    body: JSON.stringify({currentPassword: password, newPassword: 'a'.repeat(5000)})})
  assert.equal(response.status, 413)
  assert.deepEqual(await response.json(), {error: 'Request too large'})
  assert.equal((await f.api('/api/me', owner.cookie)).body.user.username, owner.username)
  assert.equal((await f.api('/api/login', null, {username: owner.username, password})).status, 200)
})

test('N07: paused real TCP reader does not block two peers or controls', {timeout: 25000}, async t => {
  const f = await fixture(t), owner = await register(f), {phone, viewer, p, v} = await pair(f, owner.cookie)
  phone.send({type: 'join-policy', askEach: true}); await barrier(phone)
  const fast = []
  for (let i = 0; i < 2; i++) {
    const peer = f.socket(`role=expert&room=${p.room}`), joined = await peer.take('joined')
    await phone.take('join-request'); phone.send({type: 'approve', participantId: joined.participantId})
    await peer.take('approved'); await phone.take('approved'); fast.push(peer)
  }
  const serverSocket = f.rooms.rooms.get(p.room).viewers.get(v.participantId).ws
  viewer.ws._socket.pause()
  t.after(() => viewer.ws._socket?.resume())
  const frame = 'data:image/jpeg;base64,' + 'A'.repeat(600000)
  for (let i = 0; i < 180 && serverSocket.bufferedAmount === 0; i++) {
    phone.send({type: 'fallback-frame', targets: [v.participantId], image: frame, sequence: i})
    await barrier(phone)
  }
  assert.ok(serverSocket.bufferedAmount > 0, 'Must actually saturate the kernel receive buffer')
  const queued = serverSocket.bufferedAmount
  for (let i = 0; i < 10; i++) phone.send({type: 'fallback-frame', targets: [v.participantId], image: frame, sequence: 999})
  await barrier(phone)
  assert.ok(serverSocket.bufferedAmount <= queued, 'Congested frames must not grow the queue')
  phone.send({type: 'status', message: 'control-survives'})
  for (const peer of fast) assert.equal((await peer.take('status')).message, 'control-survives')
  fast[0].send({type: 'undo'})
  assert.equal((await phone.take('undo')).type, 'undo')
  viewer.ws._socket.resume()
  assert.equal((await viewer.take('status', 10000)).message, 'control-survives')
  const deadline = Date.now() + 5000
  while (serverSocket.bufferedAmount && Date.now() < deadline) await sleep(20)
  phone.send({type: 'fallback-frame', image: 'data:image/jpeg;base64,YQ==', sequence: 'latest'})
  await barrier(phone, viewer, ...fast)
  for (const peer of [viewer, ...fast]) assert.equal(peer.messages.filter(m => m.type === 'fallback-frame').at(-1).sequence, 'latest')
  assert.equal(viewer.messages.some(m => m.sequence === 999), false)
  assert.equal((await f.api(`/api/rooms/${p.room}/end`, owner.cookie, {})).status, 200)
  for (const peer of [viewer, ...fast]) assert.equal((await peer.take('ended')).code, 'OWNER_ENDED')
})

test('N10-boundaries: deadline -1/equal/+1 through HTTP and sockets', async t => {
  let time = 1000
  const f = await fixture(t, {now: () => time, inviteLifetimeMs: 100, reconnectLifetimeMs: 100, annotationIdleMs: 100})
  const owner = await register(f), waiting = f.socket('role=phone', owner.cookie), w = await waiting.take('joined')
  for (time of [1099, 1100]) assert.ok((await f.api('/api/rooms/mine', owner.cookie)).body.rooms.some(r => r.code === w.room))
  time = 1101; await f.api('/api/rooms/mine', owner.cookie)
  assert.equal((await waiting.take('ended')).code, 'ROOM_EXPIRED')
  const live = await pair(f, owner.cookie)
  live.viewer.send({type: 'freeze-request', id: 'boundary'}); await live.phone.take('freeze-request')
  for (time of [1200, 1201]) { f.rooms.sweep(); assert.equal(f.rooms.rooms.get(live.p.room).lock.holder, live.v.participantId) }
  time = 1202; f.rooms.sweep(); assert.equal((await live.phone.take('release-annotation')).from, live.v.participantId)
  await live.phone.close(); await live.viewer.take('peer-left')
  for (time of [1301, 1302]) assert.ok((await f.api('/api/rooms/mine', owner.cookie)).body.rooms.some(r => r.code === live.p.room))
  time = 1303; await f.api('/api/rooms/mine', owner.cookie)
  assert.equal((await live.viewer.take('ended')).code, 'ROOM_EXPIRED')
})
