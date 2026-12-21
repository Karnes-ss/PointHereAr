import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {appProcess} from '../helpers/app-process.mjs'
import {api, password, sleep} from '../helpers/integration-server.mjs'
import {roomSocket} from '../helpers/socket.mjs'
import {launchBrowser} from '../helpers/browser.mjs'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'

test('N05: process restart retains SQLite login but terminates browser room recovery', {timeout: 60000}, async t => {
  const app = await appProcess(t), browser = await launchBrowser({headless: true})
  t.after(() => browser.close())
  const context = await browser.newContext(), user = {username: 'RestartUser', password}
  const registered = await context.request.post(`${app.base}/api/register`, {data: user})
  assert.equal(registered.status(), 201)
  const page = await context.newPage()
  await page.addInitScript(() => {
    window.__joins = 0
    window.WebSocket = new Proxy(WebSocket, {construct(Target, args) { window.__joins++; return new Target(...args) }})
  })
  await page.goto(`${app.base}/expert?create=1`)
  await page.locator('#invite-code').filter({hasText: /^[A-Z2-9]{6}$/}).waitFor()
  const room = (await page.locator('#invite-code').innerText()).trim()
  await app.stop(); await app.start()
  await page.getByRole('heading', {name: 'Room no longer available', exact: true}).waitFor({timeout: 20000})
  const me = await (await context.request.get(`${app.base}/api/me`)).json()
  assert.equal(me.user.username, user.username)
  assert.deepEqual((await (await context.request.get(`${app.base}/api/rooms/mine`)).json()).rooms, [])
  assert.equal((await context.request.post(`${app.base}/api/login`, {data: user})).status(), 200)
  const attempts = await page.evaluate(() => window.__joins)
  await sleep(3000)
  assert.equal(await page.evaluate(() => window.__joins), attempts, 'Terminal error stops reconnect loop')
  await page.goto(`${app.base}/expert?room=${room}`)
  await page.getByRole('heading', {name: 'Room no longer available', exact: true}).waitFor()
})

for (const malformed of ['oversized', 'invalid-utf8']) test(`N08-ws/${malformed}: closes only offending connection, app and other room survive`, {timeout: 20000}, async t => {
  const app = await appProcess(t)
  const owner = await api(app.base, '/api/register', null, {username: 'PayloadUser', password})
  const peers = [], connect = query => { const p = roomSocket(app.base.replace(/^http/, 'ws'), query, owner.cookie); peers.push(p); return p }
  t.after(() => Promise.all(peers.map(p => p.close())))
  const phone = connect('role=phone'), p = await phone.take('joined')
  const other = connect('role=phone'); await other.take('joined')
  const viewer = connect(`role=expert&room=${p.room}`); await viewer.take('joined')
  viewer.ws.on('error', () => {})
  const closed = once(viewer.ws, 'close')
  if (malformed === 'oversized') viewer.ws.send('x'.repeat(2000001))
  else viewer.ws.send(Buffer.from([0xc3, 0x28]), {binary: false})
  const [code] = await closed
  await sleep(300)
  console.log(malformed, 'close code:', code, 'application exit:', app.child.exitCode)
  if (app.child.exitCode !== null) console.log(app.output)
  assert.equal(app.child.exitCode, null, 'Oversize input must not terminate application')
  assert.equal(code, malformed === 'oversized' ? 1009 : 1007)
  assert.equal((await api(app.base, '/api/health')).status, 200)
  other.send({type: 'ping'}); await other.take('pong')
})

test('N06-browser: real database failure preserves signup form and succeeds after storage recovers', {timeout: 30000}, async t => {
  const app = await appProcess(t), db = new DatabaseSync(join(app.directory, 'test.db'))
  t.after(() => db.close())
  db.exec("CREATE TRIGGER injected_browser_failure BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'storage failure'); END")
  const browser = await launchBrowser({headless: true}); t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto(`${app.base}/register`)
  await page.getByLabel('Username', {exact: true}).fill('StorageBrowser')
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByLabel('Confirm password', {exact: true}).fill(password)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await page.getByRole('alert').getByText(/Something went wrong on the server/).waitFor()
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 0)
  assert.equal(await page.getByLabel('Username', {exact: true}).inputValue(), 'StorageBrowser')
  assert.equal(await page.getByRole('button', {name: 'Create account', exact: true}).isEnabled(), true)
  db.exec('DROP TRIGGER injected_browser_failure')
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await page.waitForURL(`${app.base}/`)
  await page.getByRole('link', {name: 'StorageBrowser', exact: true}).waitFor()
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 1)
})
