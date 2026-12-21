import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createHash, randomBytes, scryptSync} from 'node:crypto'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {basename, dirname, join, resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {WebSocket} from 'ws'
import {createAccounts} from '../../server/accounts.js'
import {createApiHandler} from '../../server/api.js'
import {createRoomServer} from '../../server/rooms.js'
import {testUser} from '../helpers/account.mjs'
import {roomSocket} from '../helpers/socket.mjs'

const testRoot = resolve('test-results')
await mkdir(testRoot, {recursive: true})
const directory = await mkdtemp(join(testRoot, 'admin-'))
const fixtures = []
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function fixture(name, lifetime) {
  const previousLifetime = process.env.TEMP_PASSWORD_TTL_MS
  if (lifetime !== undefined) process.env.TEMP_PASSWORD_TTL_MS = String(lifetime)
  else delete process.env.TEMP_PASSWORD_TTL_MS
  let accounts
  try { accounts = createAccounts(join(directory, `${name}.db`)) }
  finally {
    if (previousLifetime === undefined) delete process.env.TEMP_PASSWORD_TTL_MS
    else process.env.TEMP_PASSWORD_TTL_MS = previousLifetime
  }
  const rooms = createRoomServer({accounts, iceServers: () => []})
  const handler = createApiHandler({accounts, roomServer: rooms, publicOrigin: null})
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res, new URL(req.url, 'http://localhost').pathname)).catch(error => {
      console.error(error)
      res.writeHead(500); res.end()
    })
  })
  server.on('upgrade', rooms.upgrade)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const clients = []
  const f = {
    accounts, rooms, origin,
    async api(path, {body, cookie, method = 'POST', contentType = 'application/json'} = {}) {
      const response = await fetch(`${origin}${path}`, {
        method,
        headers: {...(contentType ? {'Content-Type': contentType} : {}), ...(cookie ? {Cookie: cookie} : {})},
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      })
      return {status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0]}
    },
    socket(query, cookie) {
      const client = roomSocket(origin.replace(/^http/, 'ws'), query, cookie)
      clients.push(client)
      return client
    },
    async close() {
      await Promise.all(clients.map(client => client.close()))
      rooms.close()
      await new Promise(resolve => server.close(resolve))
      accounts.close()
    },
  }
  fixtures.push(f)
  return f
}

async function expectForbiddenSocket(f, query, cookie) {
  const result = await new Promise((resolveResult, reject) => {
    const ws = new WebSocket(`${f.origin.replace(/^http/, 'ws')}/ws?${query}`, {headers: {Cookie: cookie}})
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('Timed out waiting for restricted WebSocket rejection')) }, 5000)
    ws.on('error', () => {})
    ws.on('unexpected-response', (request, response) => {
      let body = ''
      response.on('data', data => { body += data })
      response.on('end', () => { clearTimeout(timer); ws.terminate(); resolveResult({status: response.statusCode, body}) })
    })
    ws.on('open', () => { clearTimeout(timer); ws.close(); reject(new Error('Restricted session unexpectedly joined a WebSocket room')) })
  })
  assert.equal(result.status, 403)
  assert.match(result.body, /Please set a new password first/)
}

function assertPrivateMetadata(value) {
  if (Array.isArray(value)) return value.forEach(assertPrivateMetadata)
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.doesNotMatch(key, /^(password_hash|passwordHash|temporaryPassword|phoneToken|expertToken|iceServers|token_hash|sdp)$/i)
      assertPrivateMetadata(child)
    }
  } else if (typeof value === 'string') {
    assert.equal(value.includes('data:image') || value.includes('private-sdp-never-in-admin'), false)
  }
}

try {
  const f = await fixture('api')
  const admin = testUser()
  await f.accounts.createAdmin(admin.username, admin.password)
  const adminLogin = await f.api('/api/login', {body: admin})
  assert.equal(adminLogin.status, 200)
  assert.equal(adminLogin.body.user.role, 'admin')
  const adminCookie = adminLogin.cookie
  const user = testUser()
  const registered = await f.api('/api/register', {body: {...user, role: 'admin'}})
  assert.equal(registered.status, 201)
  assert.equal(registered.body.user.role, 'user', 'Registration cannot grant administrator privileges')
  const userCookie = registered.cookie

  for (const cookie of [undefined, userCookie]) {
    for (const path of ['/api/admin/users', '/api/admin/rooms']) {
      assert.equal((await f.api(path, {method: 'GET', cookie})).status, 403)
    }
    for (const action of ['disable', 'enable', 'reset-password']) {
      assert.equal((await f.api(`/api/admin/users/${user.username}/${action}`, {cookie})).status, 403)
    }
    assert.equal((await f.api('/api/admin/rooms/ABC234/end', {cookie})).status, 403)
  }
  const firstList = await f.api('/api/admin/users', {method: 'GET', cookie: adminCookie})
  assert.equal(firstList.status, 200)
  assertPrivateMetadata(firstList.body)
  const listed = firstList.body.users.find(row => row.username === user.username)
  assert.ok(listed)
  assert.equal(listed.role, 'user')
  assert.equal(listed.disabledAt, null)
  assert.ok(Number.isFinite(listed.createdAt))
  const additional = await f.api('/api/login', {body: user})
  assert.equal(additional.status, 200)
  const afterLogin = (await f.api('/api/admin/users', {method: 'GET', cookie: adminCookie})).body.users.find(row => row.username === user.username)
  assert.ok(Number.isFinite(afterLogin.lastLoginAt) && afterLogin.lastLoginAt >= listed.createdAt)

  const rejectedFormat = await f.api(`/api/admin/users/${user.username}/disable`, {cookie: adminCookie, contentType: 'text/plain'})
  assert.equal(rejectedFormat.status, 415, 'Administrative mutations require JSON')
  assert.equal((await f.api(`/api/admin/users/${user.username}/disable`, {cookie: adminCookie})).status, 200)
  for (const old of [userCookie, additional.cookie]) assert.equal((await f.api('/api/me', {method: 'GET', cookie: old})).body.user, null)
  assert.equal((await f.api('/api/login', {body: user})).status, 403, 'Disabled accounts cannot sign in')
  const disabled = (await f.api('/api/admin/users', {method: 'GET', cookie: adminCookie})).body.users.find(row => row.username === user.username)
  assert.ok(Number.isFinite(disabled.disabledAt))
  assert.equal((await f.api(`/api/admin/users/${user.username}/enable`, {cookie: adminCookie})).status, 200)
  assert.equal((await f.api('/api/me', {method: 'GET', cookie: userCookie})).body.user, null, 'Enabling cannot resurrect revoked sessions')
  const enabled = await f.api('/api/login', {body: user})
  assert.equal(enabled.status, 200)
  console.log('PASS: Admin access, role escalation prevention, user metadata, sign-in history and session revocation on deactivation')

  const owner = testUser()
  const ownerRegistered = await f.api('/api/register', {body: owner})
  const phoneRoom = f.socket('role=phone', ownerRegistered.cookie)
  const phoneJoined = await phoneRoom.take('joined')
  const expertRoom = f.socket('role=expert&create=1', ownerRegistered.cookie)
  const expertJoined = await expertRoom.take('joined')
  const resetAt = Date.now()
  const reset = await f.api(`/api/admin/users/${user.username}/reset-password`, {cookie: adminCookie})
  assert.equal(reset.status, 200)
  const temporary = reset.body.temporaryPassword
  assert.match(temporary, /^[A-Za-z2-9]{12}$/)
  assert.doesNotMatch(temporary, /[0O1lI]/)
  assert.ok(reset.body.expiresAt >= resetAt + 23 * 60 * 60_000 && reset.body.expiresAt <= Date.now() + 25 * 60 * 60_000)
  assert.equal((await f.api('/api/me', {method: 'GET', cookie: enabled.cookie})).body.user, null)
  assert.equal((await f.api('/api/login', {body: user})).status, 401, 'The old password stops working immediately')
  const viewDb = new DatabaseSync(join(directory, 'api.db'))
  try {
    const stored = viewDb.prepare('SELECT password_hash, must_change_password FROM users WHERE username = ?').get(user.username)
    assert.notEqual(stored.password_hash, temporary)
    assert.match(stored.password_hash, /^scrypt\$/)
    assert.equal(stored.must_change_password, 1)
  } finally { viewDb.close() }
  assertPrivateMetadata((await f.api('/api/admin/users', {method: 'GET', cookie: adminCookie})).body)

  const restricted = await f.api('/api/login', {body: {username: user.username, password: temporary}})
  assert.equal(restricted.status, 200)
  assert.equal(restricted.body.mustChangePassword, true)
  const restrictedCookie = restricted.cookie
  const me = await f.api('/api/me', {method: 'GET', cookie: restrictedCookie})
  assert.equal(me.body.user.username, user.username)
  assert.equal(me.body.mustChangePassword, true)
  assert.equal((await f.api('/api/login', {body: {username: user.username, password: temporary}})).status, 401, 'Temporary passwords work only once')
  for (const path of ['/api/share-origin', '/api/admin/users', '/api/admin/rooms', '/api/unknown']) {
    const forbidden = await f.api(path, {method: 'GET', cookie: restrictedCookie})
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.error, 'Please set a new password first')
  }
  for (const path of ['/api/register', '/api/login']) {
    const forbidden = await f.api(path, {body: testUser(), cookie: restrictedCookie})
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.error, 'Please set a new password first')
  }
  for (const query of ['role=phone', 'role=expert&create=1', `role=phone&room=${expertJoined.room}`, `role=expert&room=${phoneJoined.room}`]) {
    await expectForbiddenSocket(f, query, restrictedCookie)
  }
  for (const newPassword of ['short', 'x'.repeat(129), temporary]) {
    assert.equal((await f.api('/api/password', {body: {newPassword}, cookie: restrictedCookie})).status, 400)
  }
  const newPassword = 'new-test-password-2'
  const changed = await f.api('/api/password', {body: {newPassword}, cookie: restrictedCookie})
  assert.equal(changed.status, 200)
  assert.equal(changed.body.mustChangePassword, false)
  assert.ok(changed.cookie && changed.cookie !== restrictedCookie, 'Setting a password rotates the session cookie')
  assert.equal((await f.api('/api/me', {method: 'GET', cookie: restrictedCookie})).body.user, null)
  const normalMe = await f.api('/api/me', {method: 'GET', cookie: changed.cookie})
  assert.equal(normalMe.body.mustChangePassword, false)
  const normalRoom = f.socket('role=expert&create=1', changed.cookie)
  assert.equal((await normalRoom.take('joined')).type, 'joined')
  assert.equal((await f.api('/api/login', {body: {username: user.username, password: temporary}})).status, 401)
  const normalLogin = await f.api('/api/login', {body: {username: user.username, password: newPassword}})
  assert.equal(normalLogin.status, 200)
  assert.equal(normalLogin.body.mustChangePassword, false)
  console.log('PASS: Password reset revokes sessions, stores only a hash and requires a new password after one temporary login')

  const race = testUser()
  await f.api('/api/register', {body: race})
  const raceReset = await f.api(`/api/admin/users/${race.username}/reset-password`, {cookie: adminCookie})
  const raceLogins = await Promise.all([1, 2].map(() => f.api('/api/login', {body: {username: race.username, password: raceReset.body.temporaryPassword}})))
  assert.deepEqual(raceLogins.map(result => result.status).sort(), [200, 401], 'Concurrent requests must not consume the same temporary password twice')
  const limited = raceLogins.find(result => result.status === 200)
  assert.equal((await f.api('/api/logout', {cookie: limited.cookie})).status, 200)
  assert.equal((await f.api('/api/me', {method: 'GET', cookie: limited.cookie})).body.user, null)

  const peer = f.socket(`role=expert&room=${phoneJoined.room}`)
  const peerJoined = await peer.take('joined'); await phoneRoom.take('join-request')
  phoneRoom.send({type: 'approve', participantId: peerJoined.participantId})
  await peer.take('approved'); await phoneRoom.take('approved')
  phoneRoom.send({type: 'fallback-frame', image: 'data:image/jpeg;base64,cHJpdmF0ZS1mcmFtZQ=='})
  await peer.take('fallback-frame')
  peer.send({type: 'signal', signal: {description: {type: 'offer', sdp: 'private-sdp-never-in-admin'}}})
  await phoneRoom.take('signal')
  const roomList = await f.api('/api/admin/rooms', {method: 'GET', cookie: adminCookie})
  assert.equal(roomList.status, 200)
  assertPrivateMetadata(roomList.body)
  const room = roomList.body.rooms.find(row => row.code === phoneJoined.room)
  assert.ok(room)
  assert.equal(room.ownerName, owner.username)
  assert.equal(room.phoneOnline, true)
  assert.equal(room.viewersOnline, 1)
  assert.equal(room.viewerCount, 1)
  assert.ok(Number.isFinite(room.createdAt) && typeof room.status === 'string' && room.status.length > 0)
  assert.equal((await f.api(`/api/admin/rooms/${room.code}/end`, {cookie: changed.cookie})).status, 403)
  assert.equal((await f.api(`/api/admin/rooms/${room.code}/end`, {cookie: adminCookie})).status, 200)
  for (const client of [phoneRoom, peer]) assert.equal((await client.take('ended')).reason, 'An admin ended this room')
  const noRecovery = f.socket(`role=phone&room=${room.code}&token=${phoneJoined.token}`)
  assert.match((await noRecovery.take('error')).message, /doesn’t exist|expired/)
  assert.equal((await f.api('/api/admin/rooms', {method: 'GET', cookie: adminCookie})).body.rooms.some(row => row.code === room.code), false)
  assert.equal((await f.api(`/api/admin/rooms/${room.code}/end`, {cookie: adminCookie})).status, 404)
  assert.equal((await f.api('/api/admin/users/unknown9999/disable', {cookie: adminCookie})).status, 404)
  console.log('PASS: Only one concurrent login can use a temporary password. Admins see metadata and can end rooms permanently')

  const expiry = await fixture('expiry', 300)
  const expiresUser = testUser()
  await expiry.accounts.register(expiresUser.username, expiresUser.password)
  const expiresReset = await expiry.accounts.resetPassword(expiresUser.username)
  assert.ok(expiresReset.expiresAt <= Date.now() + 350, 'The environment variable shortens temporary-password validity')
  await sleep(350)
  assert.equal((await expiry.api('/api/login', {body: {username: expiresUser.username, password: expiresReset.temporaryPassword}})).status, 401)
  const regenerated = await expiry.accounts.resetPassword(expiresUser.username)
  assert.equal((await expiry.api('/api/login', {body: {username: expiresUser.username, password: regenerated.temporaryPassword}})).status, 200)
  console.log('PASS: Configured temporary password expiry and admin reissue')

  const legacyFile = join(directory, 'legacy.db')
  const legacyPassword = 'legacy-password-1'
  const salt = randomBytes(16), secret = 'old-session-token'
  const hash = ['scrypt', 16384, 8, 1, salt.toString('base64url'), scryptSync(legacyPassword, salt, 64, {N: 16384, r: 8, p: 1}).toString('base64url')].join('$')
  const legacyDb = new DatabaseSync(legacyFile)
  legacyDb.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL); CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);')
  legacyDb.prepare('INSERT INTO users VALUES (1, ?, ?, ?)').run('legacyuser', hash, Date.now())
  legacyDb.prepare('INSERT INTO sessions VALUES (?, 1, ?)').run(createHash('sha256').update(secret).digest('hex'), Date.now() + 60_000)
  legacyDb.close()
  for (let pass = 0; pass < 2; pass++) {
    const migrated = createAccounts(legacyFile)
    try {
      assert.equal(migrated.userFor(secret).username, 'legacyuser')
      const login = await migrated.login('legacyuser', legacyPassword, 'migration')
      assert.equal(login.user.role, 'user')
      assert.equal(migrated.listUsers().find(row => row.username === 'legacyuser').disabledAt, null)
    } finally { migrated.close() }
  }
  console.log('PASS: Repeatable database migration preserves existing accounts, passwords and sessions')

  const cliFile = join(directory, 'cli.db')
  const cliUser = testUser()
  const cli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/create-admin.mjs', cliUser.username], {
    env: {...process.env, DATABASE_FILE: cliFile}, input: `${cliUser.password}\n${cliUser.password}\n`, encoding: 'utf8', timeout: 10_000,
  })
  assert.equal(cli.status, 0, `Creating the administrator from the CLI failed: ${cli.stdout}\n${cli.stderr}`)
  assert.equal(`${cli.stdout}${cli.stderr}`.includes(cliUser.password), false, 'The interactive command must not echo passwords')
  const cliAccounts = createAccounts(cliFile)
  try { assert.equal((await cliAccounts.login(cliUser.username, cliUser.password, 'cli')).user.role, 'admin') }
  finally { cliAccounts.close() }
  const duplicateCli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/create-admin.mjs', cliUser.username], {
    env: {...process.env, DATABASE_FILE: cliFile}, input: `${cliUser.password}\n${cliUser.password}\n`, encoding: 'utf8', timeout: 10_000,
  })
  assert.notEqual(duplicateCli.status, 0, 'CLI creation must not silently overwrite an existing account')
  console.log('PASS: Interactive admin creation hides passwords and rejects duplicate accounts')
} finally {
  for (const f of fixtures.reverse()) await f.close()
  // This test owns exactly this generated directory beneath test-results.
  if (dirname(directory) !== testRoot || !basename(directory).startsWith('admin-')) throw new Error('Refusing to clean an unexpected test directory')
  await rm(directory, {recursive: true, force: true})
}
