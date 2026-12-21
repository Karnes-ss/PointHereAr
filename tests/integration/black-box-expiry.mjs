import test, {before, after} from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {createServer} from 'node:net'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {roomSocket} from '../helpers/socket.mjs'

// Real application process and wall clock, with supported configuration shortened.
// No server imports, database inspection, internal timer injection, or fake Date.
const directory = await mkdtemp(join(tmpdir(), 'pointhere-expiry-'))
const listener = createServer()
await new Promise(r => listener.listen(0, '127.0.0.1', r))
const port = listener.address().port
await new Promise(r => listener.close(r))
const base = `http://127.0.0.1:${port}`, secret = 'ExpiryPassword2026', adminName = `a${randomBytes(6).toString('hex')}`
const env = {...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port), DATABASE_FILE: join(directory, 'test.db'),
  INVITE_LIFETIME_MS: '4000', TEMP_PASSWORD_TTL_MS: '2000', ANNOTATION_IDLE_MS: '1000', PUBLIC_BASE_URL: '',
  TURN_URLS: '', TURN_SECRET: '', TURN_USERNAME: '', TURN_CREDENTIAL: ''}
let server, exited, adminCookie
const clients = []
const delay = ms => new Promise(r => setTimeout(r, ms))
async function api(path, body, cookie) {
  const r = await fetch(`${base}${path}`, {method: 'POST', headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})}, body: JSON.stringify(body)})
  return {status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0]}
}
async function account() {
  const username = `e${randomBytes(6).toString('hex')}`, r = await api('/api/register', {username, password: secret})
  assert.equal(r.status, 201); return {...r, username}
}
function socket(query, cookie) { const c = roomSocket(base.replace('http:', 'ws:'), query, cookie); clients.push(c); return c }
before(async () => {
  const provision = spawnSync(process.execPath, ['scripts/create-admin.mjs', adminName], {env, input: `${secret}\n${secret}\n`, encoding: 'utf8'})
  assert.equal(provision.status, 0, provision.stderr)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {env, stdio: ['ignore', 'inherit', 'inherit']})
  exited = new Promise(resolve => server.once('close', resolve))
  const deadline = Date.now() + 30000
  let ready = false
  while (Date.now() < deadline && server.exitCode === null) {
    try { if ((await fetch(`${base}/api/health`, {signal: AbortSignal.timeout(500)})).ok) { ready = true; break } } catch {}
    await delay(100)
  }
  assert.ok(ready, 'isolated application must start')
  const login = await api('/api/login', {username: adminName, password: secret})
  assert.equal(login.status, 200); adminCookie = login.cookie
})
after(async () => {
  await Promise.all(clients.map(c => c.close()))
  if (server && server.exitCode === null) server.kill()
  if (exited) await exited
  // mkdtemp generated this exact isolated directory; no application data is removed.
  await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
})

test('BT01: unactivated invitation accepts early join and rejects late join', async () => {
  const user = await account(), phone = socket('role=phone', user.cookie), joined = await phone.take('joined')
  const early = socket(`role=expert&room=${joined.room}`)
  assert.equal((await early.take('joined')).room, joined.room)
  await early.close()
  await delay(4300)
  const late = socket(`role=expert&room=${joined.room}`)
  assert.equal((await late.take('error')).code, 'ROOM_NOT_FOUND')
})

test('BT02: activated room accepts a new viewer after original invitation lifetime', async () => {
  const user = await account(), phone = socket('role=phone', user.cookie), joined = await phone.take('joined')
  const a = socket(`role=expert&room=${joined.room}`), info = await a.take('joined')
  await phone.take('join-request'); phone.send({type: 'approve', participantId: info.participantId})
  await a.take('approved'); await phone.take('approved')
  phone.send({type: 'join-policy', askEach: true})
  phone.send({type: 'ping'}); await phone.take('pong')
  await delay(4300)
  const b = socket(`role=expert&room=${joined.room}`), added = await b.take('joined')
  assert.equal((await phone.take('join-request')).participantId, added.participantId)
  b.send({type: 'signal', signal: 'not-approved'})
  b.send({type: 'ping'}); await b.take('pong'); phone.send({type: 'ping'}); await phone.take('pong')
  assert.equal(phone.messages.some(m => m.type === 'signal' && m.signal === 'not-approved'), false)
})

test('BT03: temporary password works before expiry and fails after expiry', async () => {
  const user = await account()
  const first = await api(`/api/admin/users/${user.username}/reset-password`, {}, adminCookie)
  assert.equal(first.status, 200)
  assert.equal((await api('/api/login', {username: user.username, password: first.body.temporaryPassword})).status, 200)
  const second = await api(`/api/admin/users/${user.username}/reset-password`, {}, adminCookie)
  assert.equal(second.status, 200)
  await delay(2300)
  assert.equal((await api('/api/login', {username: user.username, password: second.body.temporaryPassword})).status, 401)
  const third = await api(`/api/admin/users/${user.username}/reset-password`, {}, adminCookie)
  assert.equal((await api('/api/login', {username: user.username, password: third.body.temporaryPassword})).status, 200)
})

test('BT04: real idle timer releases annotation ownership without a client command', async () => {
  const user = await account(), phone = socket('role=phone', user.cookie), joined = await phone.take('joined'), viewers = []
  phone.send({type: 'join-policy', askEach: true})
  phone.send({type: 'ping'}); await phone.take('pong')
  for (let i = 0; i < 2; i++) {
    const c = socket(`role=expert&room=${joined.room}`), info = await c.take('joined')
    await phone.take('join-request'); phone.send({type: 'approve', participantId: info.participantId})
    await c.take('approved'); await phone.take('approved'); viewers.push({c, info})
  }
  const [a, b] = viewers
  a.c.send({type: 'freeze-request', id: 'first'})
  assert.equal((await phone.take('freeze-request')).from, a.info.participantId)
  b.c.send({type: 'freeze-request', id: 'busy'})
  assert.equal((await b.c.take('annotation-busy')).holder, a.info.participantId)
  assert.equal((await phone.take('release-annotation', 5000)).from, a.info.participantId)
  b.c.send({type: 'freeze-request', id: 'after-idle'})
  assert.equal((await phone.take('freeze-request')).from, b.info.participantId)
})
