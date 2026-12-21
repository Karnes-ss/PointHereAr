import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn, execFileSync} from 'node:child_process'
import {createServer} from 'node:net'
import {writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {WebSocket} from 'ws'
import {appProcess} from '../helpers/app-process.mjs'
import {launchBrowser} from '../helpers/browser.mjs'
import {sleep, password} from '../helpers/integration-server.mjs'

test('N04: real Caddy TLS/WSS, secure cookie, forwarded address and proxy restart', {timeout: 60000}, async t => {
  const executable = resolve(process.env.CADDY_BIN || 'test-results/integration-tools/caddy.exe')
  console.log('Caddy', execFileSync(executable, ['version'], {encoding: 'utf8'}).trim())
  const listener = createServer()
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  const origin = `https://localhost:${port}`
  const app = await appProcess(t, {TRUST_PROXY: '1', PUBLIC_BASE_URL: origin})
  const cert = join(app.directory, 'cert.pem'), key = join(app.directory, 'key.pem')
  const opensslConfig = join(app.directory, 'openssl.cnf')
  await writeFile(opensslConfig, '[req]\ndistinguished_name=dn\n[dn]\nCN=localhost\n')
  execFileSync('openssl', ['req', '-config', opensslConfig, '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], {stdio: 'pipe', windowsHide: true})
  const config = join(app.directory, 'Caddyfile')
  const slash = path => path.replaceAll('\\', '/')
  await writeFile(config, `{\n admin off\n auto_https off\n}\n${origin} {\n bind 127.0.0.1\n tls ${slash(cert)} ${slash(key)}\n reverse_proxy ${app.base}\n}\n`)
  let proxy, logs = ''
  async function stop() {
    if (proxy?.exitCode === null) { const done = new Promise(resolve => proxy.once('close', resolve)); proxy.kill(); await done }
  }
  const browser = await launchBrowser({headless: true})
  t.after(async () => { await browser.close(); await stop(); await mkdir('test-results/integration-proxy', {recursive: true}); await writeFile('test-results/integration-proxy/caddy.log', logs) })
  const ctx = await browser.newContext({ignoreHTTPSErrors: true})
  async function start() {
    proxy = spawn(executable, ['run', '--config', config, '--adapter', 'caddyfile'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']})
    proxy.stdout.on('data', d => { logs += d }); proxy.stderr.on('data', d => { logs += d })
    const until = Date.now() + 10000
    while (Date.now() < until) {
      if (proxy.exitCode !== null) throw new Error(logs)
      try { if ((await ctx.request.get(`${origin}/api/health`, {timeout: 500})).ok()) return } catch {}
      await sleep(100)
    }
    throw new Error('Caddy start timeout')
  }
  await start()
  assert.equal((await ctx.request.post(`${origin}/api/register`, {data: {username: 'ProxyUser', password}})).status(), 201)
  const cookie = (await ctx.cookies()).find(c => c.name === 'ph_session')
  assert.equal(cookie.secure, true); assert.equal(cookie.httpOnly, true); assert.equal(cookie.sameSite, 'Lax')
  assert.deepEqual(await (await ctx.request.get(`${origin}/api/share-origin`)).json(), {origin})
  const page = await ctx.newPage()
  await page.addInitScript(() => {
    window.__messages = []
    window.WebSocket = new Proxy(WebSocket, {construct(T, args) { const ws = new T(...args); ws.addEventListener('message', e => window.__messages.push(JSON.parse(e.data))); return ws }})
  })
  await page.goto(`${origin}/expert?create=1`)
  await page.waitForFunction(() => window.__messages.some(m => m.type === 'joined'))
  const before = await page.evaluate(() => window.__messages.find(m => m.type === 'joined'))
  const denied = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${origin.replace('https', 'wss')}/ws?role=expert&room=${before.room}`, {rejectUnauthorized: false, origin: 'https://foreign.invalid'})
    ws.on('error', () => {})
    ws.on('unexpected-response', (req, res) => { resolve(res.statusCode); res.resume(); ws.terminate() })
    ws.on('open', () => { ws.close(); reject(new Error('Foreign Origin allowed')) })
  })
  assert.equal(denied, 403)
  await stop(); await start()
  await page.waitForFunction(() => window.__messages.filter(m => m.type === 'joined').length >= 2)
  const restored = await page.evaluate(() => window.__messages.filter(m => m.type === 'joined').at(-1))
  assert.equal(restored.room, before.room); assert.equal(restored.participantId, before.participantId)
  for (let i = 0; i < 5; i++) assert.equal((await ctx.request.post(`${origin}/api/login`, {
    headers: {'X-Forwarded-For': `198.51.100.${i + 1}`}, data: {username: 'ProxyUser', password: 'incorrect'}})).status(), 401)
  assert.equal((await ctx.request.post(`${origin}/api/login`, {headers: {'X-Forwarded-For': '203.0.113.99'}, data: {username: 'ProxyUser', password}})).status(), 429, 'Forged addresses cannot bypass proxy login limit')
})
