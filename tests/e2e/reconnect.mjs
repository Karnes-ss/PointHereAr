import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'
import {createRoomServer} from '../../server/rooms.js'
import {roomSocket} from '../helpers/socket.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
// Exercise the production room protocol on a separate HTTP server with a short window.
const service = createRoomServer({accounts: {userFor: token => token === 'test' ? {username: 'creator'} : null}, iceServers: () => [], reconnectLifetimeMs: 250, inviteLifetimeMs: 400})
const server = createServer((req, res) => res.end())
server.on('upgrade', service.upgrade)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `ws://127.0.0.1:${server.address().port}`
const clients = []
const connect = (query, cookie) => { const client = roomSocket(origin, query, cookie); clients.push(client); return client }
try {
  const phone = connect('role=phone', 'ph_session=test')
  const p = await phone.take('joined')
  const expert = connect(`role=expert&room=${p.room}`)
  const e = await expert.take('joined')
  assert.ok(e.token, 'Both roles receive a private recovery token')
  await phone.take('join-request')
  phone.send({type: 'approve', participantId: e.participantId})
  await expert.take('approved'); await phone.take('approved')
  const replacement = connect(`role=expert&room=${p.room}&token=${e.token}`)
  await replacement.take('joined')
  assert.equal((await replacement.take('approved')).resumed, true, 'The original token can replace a stale OPEN connection')
  await phone.take('approved')
  await expert.close()
  // First-join expiry must not interrupt an activated room or its recovery.
  await new Promise(resolve => setTimeout(resolve, 420))
  await replacement.close(); await phone.take('peer-left')
  // Ask for each viewer so the newcomer stays pending.
  phone.send({type: 'join-policy', askEach: true})
  const stranger = connect(`role=expert&room=${p.room}`)
  const newcomer = await stranger.take('joined')
  assert.ok(newcomer.participantId)
  assert.equal((await phone.take('join-request')).participantId, newcomer.participantId)
  await stranger.close()
  phone.send({type: 'ping'}); await phone.take('pong')
  assert.equal(phone.messages.some(msg => msg.type === 'peer-left'), false, 'Pending viewers do not trigger a reconnect notice')
  const restored = connect(`role=expert&room=${p.room}&token=${e.token}`)
  await restored.take('joined')
  assert.equal((await restored.take('approved')).resumed, true)
  assert.equal((await phone.take('approved')).resumed, true)
  assert.equal(phone.messages.some(msg => msg.type === 'join-request'), false, 'No repeated consent for original participants')
  await restored.close(); await phone.take('peer-left')
  const until = service.rooms.get(p.room).viewers.get(e.participantId).lastDisconnectAt
  const alone = connect(`role=expert&room=${p.room}&token=${e.token}`)
  await alone.take('joined'); await alone.take('approved'); await phone.take('approved')
  // Ended rooms cannot be recovered even with the original token.
  phone.send({type: 'end-room'}); await alone.take('ended')
  const ended = connect(`role=expert&room=${p.room}&token=${e.token}`)
  assert.match((await ended.take('error')).message, /doesn’t exist|expired/)
  assert.ok(until)

  const owner = connect('role=expert&create=1', 'ph_session=test')
  const owned = await owner.take('joined')
  const guest = connect(`role=phone&room=${owned.room}`)
  const guestJoined = await guest.take('joined')
  await guest.take('join-request')
  guest.send({type: 'approve', participantId: owned.participantId}); await owner.take('approved'); await guest.take('approved')
  await owner.close(); await guest.take('peer-left')
  await guest.close()
  while (service.rooms.get(owned.room).phone.lastDisconnectAt === null) await new Promise(resolve => setTimeout(resolve, 5))
  const originalDeadline = service.rooms.get(owned.room).phone.lastDisconnectAt
  const waiting = connect(`role=expert&room=${owned.room}&token=${owned.token}`)
  await waiting.take('joined'); await waiting.close()
  assert.equal(service.rooms.get(owned.room).phone.lastDisconnectAt, originalDeadline, 'Retries cannot extend the recovery window')
  await new Promise(resolve => setTimeout(resolve, 270))
  const expired = connect(`role=phone&room=${owned.room}&token=${guestJoined.token}`)
  assert.match((await expired.take('error')).message, /doesn’t exist|expired/)
  console.log('PASS: Both roles resume with existing credentials and consent after invite expiry but cannot extend the deadline or rejoin an ended room')
} finally {
  await Promise.all(clients.map(client => client.close()))
  service.close()
  await new Promise(resolve => server.close(resolve))
}

const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
try {
  const phoneContext = await browser.newContext({permissions: ['camera', 'microphone']})
  const expertContext = await browser.newContext({permissions: ['camera', 'microphone']})
  await signInContext(phoneContext, baseUrl)
  await phoneContext.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({status: 200, contentType: 'text/javascript', body: 'window.XR8 = {}'}))
  const phone = await phoneContext.newPage(), expert = await expertContext.newPage()
  await phone.goto(`${baseUrl}/phone.html?simulate=1`)
  await phone.getByRole('button', {name: 'Desktop simulation'}).click()
  await phone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const code = await phone.locator('#room-code').textContent()
  await openViewer(expert, `${baseUrl}/expert.html?room=${code}`)
  await phone.getByRole('button', {name: 'Allow sharing', exact: true}).click()
  async function connected() {
    for (const page of [phone, expert]) await page.waitForFunction(() => document.querySelector('#remote-audio')?.srcObject?.getAudioTracks().some(track => track.readyState === 'live'), {timeout: 15000})
    await expert.waitForFunction(() => {
      const v = document.querySelector('#live-video')
      return v.videoWidth > 0 && v.srcObject?.getVideoTracks().some(track => track.readyState === 'live') && !v.classList.contains('hidden')
    }, {timeout: 15000})
  }
  async function markerCount() {
    await expert.getByRole('button', {name: 'Freeze'}).click()
    await expert.getByText('Frozen · Tap where you want to point').waitFor()
    return JSON.parse(await expert.locator('#annotation-overlay').getAttribute('data-arrows')).length
  }
  await connected()
  assert.equal(await markerCount(), 0)
  await expert.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await expert.getByText(/\(1 total\)/).waitFor()
  for (const offlineContexts of [[expertContext], [phoneContext], [expertContext, phoneContext]]) {
    assert.equal(await markerCount(), 1)
    for (const offlineContext of offlineContexts) {
      await offlineContext.setOffline(true)
      await offlineContext.pages()[0].evaluate(() => window.dispatchEvent(new Event('offline')))
    }
    // Distinguish a local outage from the phone going offline.
    await expert.locator('#connection-notice').getByText(offlineContexts.includes(expertContext) ? /Connection lost\. Reconnecting/ : /They disconnected\. Waiting for them to come back/).waitFor()
    await phone.waitForTimeout(2200)
    for (const offlineContext of offlineContexts) {
      await offlineContext.setOffline(false)
      await offlineContext.pages()[0].evaluate(() => window.dispatchEvent(new Event('online')))
    }
    await expert.locator('#connection-notice').getByText('Reconnected', {exact: true}).waitFor()
    await connected()
    assert.equal(await phone.locator('#join-request').isHidden(), true)
    assert.equal(await expert.locator('#freeze-stage').isHidden(), true, 'Recovery returns to live video')
  }
  assert.equal(await markerCount(), 1, 'Existing spatial annotations survive both reconnections')
  console.log('PASS: Both sides recover video, two-way audio and annotations after a brief outage. The viewer returns to live video')

  // Refusal must release an already-open microphone and any permission request still in flight.
  for (const gate of [false, true]) {
    const viewer = await phoneContext.newPage()
    await viewer.addInitScript(gate => {
      window.__streams = []
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async constraints => {
        const stream = await original(constraints)
        window.__streams.push(stream)
        if (gate) await new Promise(resolve => { window.__releaseMic = resolve })
        return stream
      }
    }, gate)
    await viewer.goto(`${baseUrl}/expert.html?create=1`)
    await viewer.locator('#invite-info:not(.hidden)').waitFor()
    const refusedCode = await viewer.locator('#invite-code').textContent()
    await viewer.getByRole('button', {name: 'Join audio'}).click()
    await viewer.waitForFunction(() => window.__streams.length > 0)
    const camera = await expertContext.newPage()
    await camera.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({status: 200, contentType: 'text/javascript', body: 'window.XR8 = {}'}))
    await camera.goto(`${baseUrl}/phone.html?room=${refusedCode}&simulate=1`)
    await camera.getByRole('button', {name: 'Decline', exact: true}).click()
    await viewer.getByText('They declined to share their camera', {exact: true}).waitFor()
    if (gate) await viewer.evaluate(() => window.__releaseMic())
    await viewer.waitForFunction(() => window.__streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')))
    await viewer.close(); await camera.close()
  }
  console.log('PASS: Rejection stops the microphone and discards late permission grants')

  // Simulate the five-minute recovery deadline.
  await expert.clock.install()
  await expertContext.setOffline(true)
  await expert.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expert.locator('#connection-notice').getByText(/Reconnecting/).waitFor()
  await expert.clock.fastForward(301_000)
  await expert.getByText('Couldn’t reconnect. Please create a new room', {exact: true}).first().waitFor()
  await expertContext.setOffline(false)
  await expert.evaluate(() => window.dispatchEvent(new Event('online')))
  await expert.clock.fastForward(20_000)
  assert.equal(await expert.locator('#freeze-btn').isDisabled(), true)

  // Check the retry schedule, token reuse and terminal messages with the same client module.
  const protocolSource = await readFile(new URL('../../src/shared/protocol.js', import.meta.url), 'utf8')
  const protocolUrl = `data:text/javascript;base64,${Buffer.from(protocolSource).toString('base64')}`
  const source = (await readFile(new URL('../../src/client/shared/room.js', import.meta.url), 'utf8'))
    .replace("'../../shared/protocol.js'", JSON.stringify(protocolUrl))
  const transport = await browser.newPage()
  await transport.goto(baseUrl)
  await transport.clock.install({time: new Date('2026-01-01T00:00:00Z')})
  await transport.clock.pauseAt(new Date('2026-01-01T00:00:01Z'))
  await transport.evaluate(async source => {
    window.__attempts = []
    window.__states = []
    window.WebSocket = class {
      static OPEN = 1; static CLOSED = 3
      readyState = 0
      constructor(url) { this.url = url; window.__attempts.push({at: Date.now(), url}); window.__socket = this }
      close() { this.readyState = 3; this.onclose?.() }
      send() {}
    }
    const {connectRoom} = await import(`data:text/javascript;base64,${btoa(unescape(encodeURIComponent(source)))}`)
    window.__room = connectRoom('expert', null, () => {}, state => window.__states.push(state), null, true)
    window.__socket.readyState = 1; window.__socket.onopen()
    window.__socket.onmessage({data: JSON.stringify({type: 'joined', room: 'ABC234', token: 'private'})})
    window.__socket.close()
  }, source)
  for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
    const before = await transport.evaluate(() => window.__attempts.length)
    await transport.clock.runFor(delay - 1)
    assert.equal(await transport.evaluate(() => window.__attempts.length), before)
    await transport.clock.runFor(1)
    assert.equal(await transport.evaluate(() => window.__attempts.length), before + 1)
    const url = new URL(await transport.evaluate(() => window.__socket.url))
    assert.equal(url.searchParams.get('token'), 'private')
    assert.equal(url.searchParams.get('create'), null)
    await transport.evaluate(() => window.__socket.close())
  }
  await transport.clock.runFor(15_000)
  await transport.evaluate(() => window.__socket.onmessage({data: JSON.stringify({type: 'rejected'})}))
  const stopped = await transport.evaluate(() => window.__attempts.length)
  await transport.clock.fastForward(301_000)
  assert.equal(await transport.evaluate(() => window.__attempts.length), stopped)
  console.log('PASS: Retries reuse credentials, back off at 1/2/4/8/15 seconds and stop on rejection or five-minute timeout')
} finally {
  await browser.close()
}
