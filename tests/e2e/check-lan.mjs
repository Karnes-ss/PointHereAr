// Integration check against a running dev:mobile instance. No system trust changes.
import assert from 'node:assert/strict'
import {createHash, randomBytes, X509Certificate} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {get} from 'node:https'
import {once} from 'node:events'
import {isIPv4} from 'node:net'
import {WebSocket} from 'ws'
import qr from 'qrcode-generator'
import {launchBrowser} from '../helpers/browser.mjs'

const port = Number(process.env.PORT || 5173)
const desktop = 'http://localhost:' + port
const {origin} = await (await fetch(desktop + '/api/share-origin')).json()
const {hostname, protocol} = new URL(origin)
assert.ok(isIPv4(hostname) && protocol === 'https:')
const {ca, cert} = JSON.parse(readFileSync('data/lan-tls/' + hostname + '.json'))
const download = 'http://' + hostname + ':' + port + '/PointHere.cer'
const root = new X509Certificate(ca)
assert.deepEqual(Buffer.from(await (await fetch(download)).arrayBuffer()), root.raw)
assert.equal((await fetch(new URL('/api/me', download))).status, 404)
assert.ok((await (await fetch(desktop + '/mobile-setup')).text()).includes(root.fingerprint256))
await new Promise((resolve, reject) => get(origin + '/phone.html', {ca}, res => {
  res.resume()
  res.statusCode === 200 ? resolve() : reject(new Error(String(res.statusCode)))
}).on('error', reject))
const socket = new WebSocket('wss://' + new URL(origin).host + '/ws?role=phone', {ca, origin, handshakeTimeout: 5000})
await once(socket, 'open')
socket.close()
const spki = new X509Certificate(cert).publicKey.export({format: 'der', type: 'spki'})
const pin = createHash('sha256').update(spki).digest('base64')
const browser = await launchBrowser({headless: true, args: ['--ignore-certificate-errors-spki-list=' + pin,
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']})
try {
  const page = await browser.newPage()
  await page.goto(desktop)
  await page.locator('a[href="/mobile-setup"]').waitFor({timeout: 5000})
  const image = qr(0, 'M')
  image.addData(origin + '/phone.html')
  image.make()
  const path = image.createSvgTag({margin: 8, scalable: true}).match(/<path d="([^"]+)"/)[1]
  assert.equal(await page.locator('.home-qr svg path').getAttribute('d'), path)
  const phone = await browser.newPage({isMobile: true, viewport: {width: 390, height: 844}})
  const started = Date.now()
  await phone.goto(origin + '/phone.html')
  await phone.getByText('Sign in to create a room', {exact: true}).waitFor({timeout: 15000})
  assert.ok(await phone.evaluate(() => isSecureContext && !!navigator.mediaDevices?.getUserMedia))
  console.log('PASS: public cert, HTTPS, WSS, QR, secure mobile login and camera API', Date.now() - started, 'ms')
  // Opt in because this creates and removes an isolated account on the running server.
  if (process.argv.includes('--room')) {
    const password = randomBytes(18).toString('hex')
    const username = 'qr' + randomBytes(6).toString('hex')
    const api = page.context().request
    assert.ok((await api.post(desktop + '/api/register', {data: {username, password}})).ok())
    try {
      await page.goto(desktop + '/expert.html')
      await page.click('#create-room', {timeout: 8000})
      const invite = page.locator('#invite-qr svg path')
      await invite.waitFor({state: 'visible', timeout: 8000})
      const room = await page.locator('#invite-code').textContent()
      assert.match(room, /^[A-Z2-9]{6}$/)
      const link = origin + '/join?room=' + room
      assert.equal(await page.locator('#invite-link').textContent(), link)
      const expected = qr(0, 'M')
      expected.addData(link)
      expected.make()
      assert.equal(await invite.getAttribute('d'), expected.createSvgTag({margin: 0, scalable: true}).match(/<path d="([^"]+)"/)[1])
      await phone.goto(link)
      await phone.getByRole('button', {name: 'Share my camera', exact: true}).click({timeout: 8000})
      await phone.waitForFunction(code => document.querySelector('#room-code')?.textContent === code, room, {timeout: 10000})
      console.log('PASS: desktop created room, exact invite QR, mobile joined same room via WSS')
    } finally {
      assert.ok((await api.post(desktop + '/api/account/delete', {data: {password}})).ok())
    }
  }
} finally { await browser.close() }
