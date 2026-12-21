import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const base = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
const errors = []
async function context() {
  const context = await browser.newContext({permissions: ['camera', 'microphone']})
  await context.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({status: 200, contentType: 'text/javascript', body: 'window.XR8 = {}'}))
  await context.addInitScript(() => {
    window.__pcs = []; window.__roomMessages = []
    window.WebSocket = new Proxy(WebSocket, {construct(Target, args) {
      const ws = new Target(...args)
      if (new URL(ws.url).pathname === '/ws') {
        window.__roomSocket = ws
        ws.addEventListener('message', event => {
          const msg = JSON.parse(event.data); window.__roomMessages.push(msg)
          if (msg.type === 'joined') window.__participantId = msg.participantId
        })
      }
      return ws
    }})
    window.RTCPeerConnection = new Proxy(RTCPeerConnection, {construct(Target, args) {
      const pc = new Target(...args); window.__pcs.push(pc); return pc
    }})
  })
  context.on('page', page => { page.setDefaultTimeout(15_000); page.on('pageerror', error => errors.push(error.message)) })
  return context
}
async function live(page) {
  await page.waitForFunction(() => {
    const video = document.querySelector('#live-video')
    return video.videoWidth > 0 && !video.classList.contains('hidden') && video.srcObject?.getVideoTracks()[0]?.readyState === 'live'
  })
}
async function freeze(page) {
  await page.getByRole('button', {name: 'Freeze', exact: true}).click()
  await page.getByText('Frozen · Tap where you want to point', {exact: true}).waitFor()
  return JSON.parse(await page.locator('#annotation-overlay').getAttribute('data-arrows'))
}
async function release(page) { await page.waitForFunction(() => window.__roomMessages.filter(msg => msg.type === 'annotation-lock').at(-1)?.holder === null) }
try {
  const phoneContext = await context(), ac = await context(), bc = await context()
  await signInContext(phoneContext, base)
  const phone = await phoneContext.newPage(), a = await ac.newPage(), b = await bc.newPage()
  await phone.goto(`${base}/phone.html?simulate=1`)
  await phone.evaluate(() => { window.__primaryAudio = document.querySelector('#remote-audio') })
  await phone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  await phone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const code = await phone.locator('#room-code').textContent()
  // The first approval covers later viewers.
  await openViewer(a, `${base}/expert.html?room=${code}`, 'Alex')
  await phone.getByText('Alex (guest) wants to see your camera. Allow?', {exact: true}).waitFor()
  assert.equal(await phone.locator('#join-request-later').isVisible(), true)
  await phone.getByRole('button', {name: 'Allow sharing', exact: true}).click()
  await openViewer(b, `${base}/expert.html?room=${code}`)
  await phone.locator('#join-toast').getByText('Viewer 2 joined', {exact: true}).waitFor()
  await phone.getByText('2 watching', {exact: true}).waitFor()
  await phone.locator('#join-toast').waitFor({state: 'hidden', timeout: 6000})
  assert.equal(await phone.locator('#join-request').isHidden(), true)
  for (const page of [a, b]) await live(page)
  await phone.waitForFunction(() => [...document.querySelectorAll('audio[data-viewer-id]')].filter(audio => audio.srcObject?.getAudioTracks()[0]?.readyState === 'live').length === 2)
  assert.equal(await phone.evaluate(() => window.__pcs.length), 2)

  await freeze(a)
  await phone.getByText('Alex (guest) is annotating. Hold your phone still', {exact: true}).waitFor()
  const framesBefore = await b.evaluate(() => document.querySelector('#live-video').getVideoPlaybackQuality().totalVideoFrames)
  await b.waitForFunction(n => document.querySelector('#live-video').getVideoPlaybackQuality().totalVideoFrames >= n + 3,
    framesBefore, {timeout: 5000})
  await a.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await a.getByText(/\(1 total\)/).waitFor()
  await b.waitForFunction(() => {
    const v = document.querySelector('#live-video'), c = document.createElement('canvas')
    c.width = 320; c.height = 480
    const ctx = c.getContext('2d'); ctx.drawImage(v, 0, 0, 320, 480)
    const pixels = ctx.getImageData(0, 0, 320, 150).data
    let count = 0
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 110 && pixels[i + 1] < 150 && pixels[i + 2] > 200) count++
    return count > 30
  })
  await release(a)
  const arrows = await freeze(b)
  assert.equal(arrows.length, 1)
  await b.locator('#annotation-overlay').click({position: {x: 200, y: 200}})
  await b.getByText(/\(2 total\)/).waitFor()
  await a.getByRole('button', {name: 'Undo', exact: true}).click()
  await a.getByText(/Undone \(1 left\)/).waitFor()
  await a.getByRole('button', {name: 'Undo', exact: true}).click()
  await a.getByText('Nothing to undo', {exact: true}).waitFor()
  const remaining = await freeze(b)
  assert.equal(remaining.length, 1); assert.notEqual(remaining[0].id, arrows[0].id, 'A undo preserves B annotation')
  await b.getByRole('button', {name: 'Back to live', exact: true}).click()
  await release(b)
  console.log('PASS: Guest names, first approval, automatic admission, independent media, shared annotations, private freeze and per-author undo')

  await b.evaluate(() => { window.__originalTrack = document.querySelector('#live-video').srcObject.getVideoTracks()[0] })
  await phone.evaluate(() => {
    const pc = window.__pcs[0]
    Object.defineProperty(pc, 'connectionState', {configurable: true, get: () => 'failed'})
    pc.onconnectionstatechange(new Event('connectionstatechange'))
  })
  const bFrames = await b.evaluate(() => window.__roomMessages.filter(msg => msg.type === 'fallback-frame').length)
  const aFrames = await a.evaluate(() => window.__roomMessages.filter(msg => msg.type === 'fallback-frame').length)
  await a.waitForFunction(before => window.__roomMessages.filter(msg => msg.type === 'fallback-frame').length > before, aFrames)
  assert.equal(await b.evaluate(() => window.__roomMessages.filter(msg => msg.type === 'fallback-frame').length), bFrames, 'Healthy viewer must not receive the failed connection\'s fallback images')
  await phone.locator('#retry-media-phone').click()
  await phone.waitForFunction(() => window.__pcs.length === 3 && window.__pcs[2].connectionState === 'connected')
  assert.equal(await phone.evaluate(() => window.__pcs[1].connectionState), 'connected')
  assert.equal(await b.evaluate(() => document.querySelector('#live-video').srcObject.getVideoTracks()[0] === window.__originalTrack), true)
  await live(a)
  await phone.locator('#phone-viewer-count').click()
  phone.once('dialog', dialog => dialog.accept())
  await phone.getByRole('button', {name: 'Remove Viewer 2', exact: true}).click()
  await b.getByText('You were removed from the room', {exact: true}).waitFor()
  await phone.getByText('1 watching', {exact: true}).waitFor()
  assert.equal(await phone.locator('audio[data-viewer-id]').count(), 1)
  await live(a)
  assert.deepEqual(errors, [])
  await phone.screenshot({path: 'test-results/multi-viewer-phone.png'})
  for (const [width, height] of [[390, 844], [320, 740], [844, 390]]) {
    await phone.setViewportSize({width, height})
    await phone.waitForTimeout(600) // Let the existing 500 ms glass tone sampler adapt after resizing.
    const panel = await phone.locator('#phone-viewers').boundingBox()
    assert.ok(panel.x >= 0 && panel.x + panel.width <= width && panel.y + panel.height < height)
    await phone.screenshot({path: `test-results/multi-viewer-phone-${width}.png`})
  }
  console.log('PASS: Retrying one viewer preserves other streams. Removal prompts for confirmation and cleans up audio')
  // Require approval for each new viewer.
  await phone.getByLabel('Ask before new viewers join').check()
  const pending = await bc.newPage()
  await openViewer(pending, `${base}/expert.html?room=${code}`)
  await phone.locator('#join-request:not(.hidden)').waitFor()
  assert.equal(await phone.locator('#join-request-later').isHidden(), true)
  await pending.close()
  await phone.locator('#join-request').waitFor({state: 'hidden'})
  assert.equal(await phone.locator('#connection-notice').isHidden(), true, 'Pending viewer leaving is not a phone network failure')
  await a.close()
  await phone.getByText('A viewer stepped away. The room is still open', {exact: true}).waitFor()
  assert.equal(await phone.locator('#connection-notice').isHidden(), true, 'Last approved viewer leaving is not a phone network failure')
  assert.equal(await phone.evaluate(() => window.__primaryAudio === document.querySelector('#remote-audio') && window.__primaryAudio.srcObject === null), true)
  assert.equal(await phone.locator('audio[data-viewer-id]').count(), 0)
  console.log('PASS: Leaving clears pending requests and audio sources without a false disconnect notice')
  const voicePhone = await phoneContext.newPage(), voiceViewer = await ac.newPage()
  await voicePhone.addInitScript(() => { HTMLCanvasElement.prototype.captureStream = undefined })
  await voicePhone.goto(`${base}/phone.html?simulate=1`)
  await voicePhone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  await voicePhone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const voiceCode = await voicePhone.locator('#room-code').textContent()
  await openViewer(voiceViewer, `${base}/expert.html?room=${voiceCode}`)
  await voicePhone.getByRole('button', {name: 'Allow sharing', exact: true}).click()
  for (const page of [voicePhone, voiceViewer]) await page.waitForFunction(() => window.__pcs[0]?.connectionState === 'connected'
    && document.querySelector('#remote-audio')?.srcObject?.getAudioTracks()[0]?.readyState === 'live')
  assert.equal(await voicePhone.evaluate(() => window.__pcs[0].getSenders().some(sender => sender.track?.kind === 'video')), false)
  const frames = await voiceViewer.evaluate(() => window.__roomMessages.filter(msg => msg.type === 'fallback-frame').length)
  await voiceViewer.waitForFunction(before => window.__roomMessages.filter(msg => msg.type === 'fallback-frame').length > before, frames)
  await voiceViewer.waitForFunction(() => document.querySelector('#relay-frame').naturalWidth > 0 && !document.querySelector('#relay-frame').classList.contains('hidden'))
  assert.deepEqual(errors, [])
  console.log('PASS: Two-way audio and JPEG previews continue without a video track')
} finally { await browser.close() }
