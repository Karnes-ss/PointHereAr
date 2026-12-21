import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {WebSocket} from 'ws'
import {createAccounts} from '../../server/accounts.js'
import {createApiHandler} from '../../server/api.js'
import {createRoomServer} from '../../server/rooms.js'
import {clientAddress, isSecure} from '../../server/client-address.js'
import {roomSocket} from '../helpers/socket.mjs'
import {registerCookie, testUser} from '../helpers/account.mjs'
import {launchBrowser} from '../helpers/browser.mjs'

const previousTrust = process.env.TRUST_PROXY
const directory = await mkdtemp(join(tmpdir(), 'pointhere-guards-'))
let sequence = 0
async function fixture(options = {}) {
  const accounts = createAccounts(join(directory, `${sequence++}.db`))
  const rooms = createRoomServer({accounts, iceServers: () => [], ...options})
  const handler = createApiHandler({accounts, roomServer: rooms})
  const server = createServer(handler)
  server.on('upgrade', rooms.upgrade)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const clients = []
  return {
    accounts, rooms, origin,
    async api(path, body, headers = {}) {
      const response = await fetch(`${origin}${path}`, {method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(body)})
      return {status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0], setCookie: response.headers.get('set-cookie')}
    },
    socket(query, cookie, headers = {}) {
      const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws?${query}`, {headers: {...headers, ...(cookie ? {Cookie: cookie} : {})}})
      const messages = []
      ws.on('message', data => messages.push(JSON.parse(data.toString())))
      const client = {
        ws, messages, send(value) { ws.send(JSON.stringify(value)) },
        async take(type) {
          const deadline = Date.now() + 5000
          while (Date.now() < deadline) {
            const at = messages.findIndex(msg => msg.type === type)
            if (at >= 0) return messages.splice(at, 1)[0]
            await new Promise(resolve => setTimeout(resolve, 10))
          }
          throw new Error(`No ${type}: ${JSON.stringify(messages)}`)
        },
        async close() {
          if (ws.readyState === WebSocket.CLOSED) return
          await new Promise(resolve => { ws.once('close', resolve); ws.close() })
        },
      }
      clients.push(client)
      return client
    },
    denied(originHeader, headers = {}) {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws?role=phone`, {headers: {Origin: originHeader, ...headers}})
        const timer = setTimeout(() => { ws.terminate(); reject(new Error('Origin check timed out')) }, 5000)
        ws.on('error', () => {})
        ws.on('unexpected-response', (req, response) => {
          response.resume(); clearTimeout(timer); ws.terminate(); resolve(response.statusCode)
        })
        ws.on('open', () => { clearTimeout(timer); ws.close(); reject(new Error('Foreign Origin was accepted')) })
      })
    },
    async close() {
      await Promise.all(clients.map(client => client.close()))
      rooms.close()
      await new Promise(resolve => server.close(resolve))
      accounts.close()
    },
  }
}

try {
  for (const trust of ['', '1']) {
    process.env.TRUST_PROXY = trust
    const fake = {headers: {'x-forwarded-for': 'spoofed, 198.51.100.1', 'x-forwarded-proto': 'https'}, socket: {remoteAddress: '127.0.0.1', encrypted: false}}
    assert.equal(clientAddress(fake), trust ? '198.51.100.1' : '127.0.0.1')
    assert.equal(isSecure(fake), !!trust)
    const f = await fixture()
    try {
      const user = testUser()
      const forwarded = {'X-Forwarded-For': '203.0.113.99, 198.51.100.1', 'X-Forwarded-Proto': 'https'}
      const registered = await f.api('/api/register', user, forwarded)
      assert.equal(registered.status, 201)
      assert.equal(registered.setCookie.includes('Secure'), !!trust, 'Forged protocol must not change cookies without TRUST_PROXY')
      for (let i = 0; i < 5; i++) {
        const failure = await f.api('/api/login', {...user, password: 'wrong-password'}, {'X-Forwarded-For': trust ? `203.0.113.${i}, 198.51.100.1` : `198.51.100.${i}`})
        assert.equal(failure.status, 401)
      }
      assert.equal((await f.api('/api/login', user, {'X-Forwarded-For': '198.51.100.2'})).status, trust ? 200 : 429)
      assert.equal((await f.api('/api/login', user, {'X-Forwarded-For': '198.51.100.1'})).status, 429)
      for (let i = 0; i < 10; i++) {
        const msg = await f.socket('role=phone&room=ZZZZZZ', null, {'X-Forwarded-For': trust ? `203.0.113.${i}, 198.51.100.1` : `198.51.100.${i}`}).take('error')
        assert.equal(msg.code, i === 9 ? 'TOO_MANY_ATTEMPTS' : 'ROOM_NOT_FOUND')
      }
      const other = f.socket('role=expert&create=1', registered.cookie, {'X-Forwarded-For': '198.51.100.2'})
      assert.equal((await other.take(trust ? 'joined' : 'error')).type, trust ? 'joined' : 'error')
      console.log(`PASS: TRUST_PROXY=${trust || 'unset'} resolves client IPs and isolates room and login limits with secure cookies`)
    } finally { await f.close() }
  }

  for (const trust of ['', '1']) {
    process.env.TRUST_PROXY = trust
    const f = await fixture({publicOrigin: 'https://share.example'})
    try {
      const {cookie} = await f.api('/api/register', testUser())
      const proxy = trust ? {'X-Forwarded-Proto': 'https'} : {}
      const same = trust ? f.origin.replace(/^http:/, 'https:') : f.origin
      for (const origin of [undefined, same, 'https://share.example']) {
        const joined = await f.socket('role=expert&create=1', cookie, {...proxy, ...(origin ? {Origin: origin} : {})}).take('joined')
        assert.ok(joined.room)
      }
      assert.equal(await f.denied('https://foreign.example', proxy), 403)
      assert.equal(await f.denied('', proxy), 403)
      assert.equal(await f.denied(trust ? f.origin : f.origin.replace(/^http:/, 'https:'), {'X-Forwarded-Proto': 'https'}), 403)
      console.log(`PASS: TRUST_PROXY=${trust || 'unset'} allows same, public and absent origins and rejects cross-site requests with 403`)
    } finally { await f.close() }
  }

  process.env.TRUST_PROXY = ''
  const f = await fixture()
  try {
    const owner = await f.api('/api/register', testUser())
    const stranger = await f.api('/api/register', testUser())
    const active = []
    for (const role of ['phone', 'expert', 'phone']) {
      const socket = f.socket(role === 'phone' ? 'role=phone' : 'role=expert&create=1', owner.cookie)
      const joined = await socket.take('joined')
      active.push({socket, joined, role})
      assert.equal(f.rooms.rooms.get(joined.room).createdById, f.accounts.userFor(owner.cookie.split('=')[1]).id)
    }
    const full = await f.socket('role=expert&create=1', owner.cookie).take('error')
    assert.equal(full.code, 'ROOM_LIMIT')
    assert.equal(full.message, 'You already have 3 open rooms. End one you no longer need before creating another')
    await active[2].socket.close()
    assert.ok((await f.socket('role=expert&create=1', owner.cookie).take('joined')).room)
    assert.equal(f.rooms.rooms.has(active[2].joined.room), false, 'Abandoned empty room is reclaimed before enforcing the limit')
    assert.ok((await f.socket('role=phone', stranger.cookie).take('joined')).room)
    const before = f.rooms.rooms.size
    const restored = f.socket(`role=phone&room=${active[0].joined.room}&token=${active[0].joined.token}`, owner.cookie)
    assert.equal((await restored.take('joined')).token, active[0].joined.token)
    assert.equal(f.rooms.rooms.size, before, 'Recovery must not create another room')
    restored.send({type: 'end-room'}); await restored.take('ended')
    assert.ok((await f.socket('role=expert&create=1', owner.cookie).take('joined')).room)
    f.rooms.rooms.get(active[1].joined.room).expiresAt = Date.now() - 1
    assert.ok((await f.socket('role=phone', owner.cookie).take('joined')).room, 'Expired rooms do not occupy capacity')
    console.log('PASS: Room limits count both roles per account, exclude resumed rooms and release idle, ended or expired rooms')
  } finally { await f.close() }
} finally {
  if (previousTrust === undefined) delete process.env.TRUST_PROXY
  else process.env.TRUST_PROXY = previousTrust
  await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
}

// Verify that both existing frontends display the server's capacity message.
const base = process.env.BASE_URL || 'http://localhost:5173'
const {cookie} = await registerCookie(base)
const rooms = []
const browser = await launchBrowser({headless: true})
try {
  for (let i = 0; i < 3; i++) {
    const socket = roomSocket(base.replace(/^http/, 'ws'), 'role=expert&create=1', cookie)
    rooms.push(socket); await socket.take('joined')
  }
  const context = await browser.newContext()
  await context.addCookies([{name: 'ph_session', value: cookie.split('=')[1], url: base}])
  const page = await context.newPage()
  await page.goto(`${base}/phone.html?simulate=1`)
  await page.getByText('You have too many open rooms. Open “My rooms” to end one, then try again', {exact: true}).waitFor()
  await page.getByRole('link', {name: 'My rooms', exact: true}).click()
  await page.locator('#my-rooms-list li').nth(2).waitFor()
  await page.goto(`${base}/expert.html?create=1`)
  await page.getByText('You already have 3 open rooms. End one you no longer need under “My rooms” below, then create a new room', {exact: true}).waitFor()
  // The limit message comes with the list of open rooms; ending one there frees a place.
  const list = page.locator('#my-rooms-list li')
  await list.nth(2).waitFor()
  assert.equal(await list.count(), 3)
  page.once('dialog', dialog => dialog.accept())
  const firstCode = (await list.first().locator('span').first().textContent()).slice(0, 6)
  await page.getByRole('button', {name: `End room ${firstCode}`}).click()
  await page.getByText(`Room ${firstCode} ended. You can create a new room now`, {exact: true}).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('#my-rooms-list li').length === 2)
  await page.getByRole('button', {name: 'Create room', exact: true}).click()
  await page.locator('#invite-code').filter({hasText: /^[A-Z2-9]{6}$/}).waitFor()
  console.log('PASS: Both roles show room limits. Viewers can close an owned room and create another')
} finally {
  await browser.close()
  await Promise.all(rooms.map(socket => socket.close()))
}
