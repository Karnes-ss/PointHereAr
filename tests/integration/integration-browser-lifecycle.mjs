import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const base = process.env.BASE_URL || 'http://127.0.0.1:5173'
const output = process.env.TEST_EVIDENCE_DIR || 'test-results/integration-browser-lifecycle'
await mkdir(output, {recursive: true})
const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
after(() => browser.close())

async function session(t) {
  const contexts = [], pages = [], errors = []
  let ownerContext, room
  t.after(async () => {
    try {
      for (const [index, page] of pages.entries()) if (!page.isClosed()) {
        await page.screenshot({path: `${output}/${t.name.split(':')[0]}-${index}.png`}).catch(() => {})
      }
      if (room) await ownerContext.request.post(`${base}/api/rooms/${room}/end`, {data: {}})
    } finally { await Promise.all(contexts.map(context => context.close())) }
    assert.deepEqual(errors, [])
  })
  async function context(options = {}) {
    const ctx = await browser.newContext({permissions: ['camera', 'microphone']}); contexts.push(ctx)
    await ctx.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({contentType: 'text/javascript', body: 'window.XR8 = {}'}))
    await ctx.addInitScript(({denyMicrophone = false, holdMicrophone = false}) => {
      window.__denyMicrophone = denyMicrophone; window.__holdMicrophone = holdMicrophone
      window.__tracks = []; window.__pcs = []; window.__sent = []
      // addInitScript also runs on the initial about:blank page, before a secure origin exists.
      if (!navigator.mediaDevices) return
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (window.__denyMicrophone) throw new DOMException('Test denial', 'NotAllowedError')
        const stream = await getUserMedia(constraints)
        window.__tracks.push(...stream.getTracks())
        if (window.__holdMicrophone) {
          window.__microphoneWaiting = true
          await new Promise(resolve => { window.__releaseMicrophone = resolve })
        }
        window.__microphoneReturned = true
        return stream
      }
      window.RTCPeerConnection = new Proxy(RTCPeerConnection, {construct(Target, args) {
        const pc = new Target(...args); window.__pcs.push(pc); return pc
      }})
      const replaceTrack = RTCRtpSender.prototype.replaceTrack
      RTCRtpSender.prototype.replaceTrack = async function(track) {
        await replaceTrack.call(this, track)
        if (track && window.__holdReplace) {
          window.__replaceWaiting = true
          await new Promise(resolve => { window.__releaseReplace = resolve })
          window.__replaceCompleted = true
        }
      }
      window.WebSocket = new Proxy(WebSocket, {construct(Target, args) {
        const ws = new Target(...args), send = ws.send.bind(ws)
        if (new URL(ws.url).pathname === '/ws') ws.send = data => { window.__sent.push(JSON.parse(data)); send(data) }
        return ws
      }})
    }, options)
    ctx.on('page', page => {
      pages.push(page); page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message))
    })
    return ctx
  }
  ownerContext = await context(); await signInContext(ownerContext, base)
  const phone = await ownerContext.newPage()
  await phone.goto(`${base}/phone?simulate=1`)
  await phone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  await phone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  room = (await phone.locator('#room-code').textContent()).trim()
  await phone.locator('#phone-viewer-count').click()
  await phone.locator('#ask-each').check()
  async function viewer(name, options = {}, approve = true) {
    const ctx = await context(options), page = await ctx.newPage()
    await openViewer(page, `${base}/expert?room=${room}`, name)
    await phone.locator('#join-request-text').getByText(`${name.trim()} (guest) wants to see your camera. Allow?`, {exact: true}).waitFor()
    if (approve) await phone.getByRole('button', {name: 'Allow sharing', exact: true}).click()
    return {page, context: ctx}
  }
  async function end() {
    const response = await ownerContext.request.post(`${base}/api/rooms/${room}/end`, {data: {}})
    assert.equal(response.status(), 200)
  }
  return {phone, viewer, end, room}
}
async function connected(page) {
  await page.waitForFunction(() => {
    const video = document.querySelector('#live-video')
    return video.videoWidth > 0 && video.srcObject?.getVideoTracks().some(track => track.readyState === 'live') && !video.classList.contains('hidden')
  })
}
async function freeze(page) {
  await page.getByRole('button', {name: 'Freeze', exact: true}).click()
  await page.getByText('Frozen · Tap where you want to point', {exact: true}).waitFor()
}
async function releasedMedia(page) {
  const state = await page.evaluate(() => ({
    tracks: window.__tracks.map(track => track.readyState), peers: window.__pcs.map(pc => pc.signalingState),
    video: document.querySelector('#live-video').srcObject, audio: document.querySelector('#remote-audio').srcObject,
    voiceElements: document.querySelectorAll('audio[data-voice-peer]').length,
  }))
  assert.ok(state.tracks.every(value => value === 'ended'))
  assert.ok(state.peers.every(value => value === 'closed'))
  assert.equal(state.video, null); assert.equal(state.audio, null); assert.equal(state.voiceElements, 0)
}

test('JB01: room end during microphone permission stops the late stream and sends no media-ready', {timeout: 40000}, async t => {
  const f = await session(t), {page} = await f.viewer('Pending mic', {holdMicrophone: true})
  await page.waitForFunction(() => window.__microphoneWaiting === true)
  await f.end(); await page.getByRole('heading', {name: 'Room ended', exact: true}).waitFor()
  await page.evaluate(() => window.__releaseMicrophone())
  await page.waitForFunction(() => window.__microphoneReturned && window.__tracks.every(track => track.readyState === 'ended'))
  assert.ok(await page.evaluate(() => window.__tracks.length > 0), 'Exercise an actual granted fake-device stream')
  await releasedMedia(page)
  assert.equal(await page.locator('#audio-status').textContent(), 'Microphone off')
  assert.equal(await page.evaluate(() => window.__sent.some(msg => msg.type === 'media-ready')), false)
})

test('JB02: room end while real voice-track replacement is pending must keep microphone off', {timeout: 50000}, async t => {
  const f = await session(t), {page: a} = await f.viewer('Mic retry', {denyMicrophone: true})
  await connected(a)
  const {page: b} = await f.viewer('Voice peer'); await connected(b)
  await a.waitForFunction(() => [...document.querySelectorAll('audio[data-voice-peer]')].some(audio => audio.srcObject?.getAudioTracks().length))
  await a.evaluate(() => { window.__denyMicrophone = false; window.__holdReplace = true })
  await a.getByRole('button', {name: 'Join audio', exact: true}).click()
  await a.waitForFunction(() => window.__replaceWaiting === true)
  await f.end(); await a.getByRole('heading', {name: 'Room ended', exact: true}).waitFor()
  assert.equal(await a.locator('#audio-status').textContent(), 'Microphone off')
  await a.evaluate(() => window.__releaseReplace())
  await a.waitForFunction(() => window.__replaceCompleted === true)
  await releasedMedia(a)
  assert.deepEqual(await a.evaluate(() => ({status: document.querySelector('#audio-status').textContent,
    muteDisabled: document.querySelector('#mute-expert').disabled})), {status: 'Microphone off', muteDisabled: true})
})

test('JB03: removing a frozen viewer releases lock and media while another viewer keeps annotating', {timeout: 50000}, async t => {
  const f = await session(t), {page: a} = await f.viewer('Removed'), {page: b} = await f.viewer('Stays')
  await connected(a); await connected(b); await freeze(a)
  await b.waitForFunction(() => document.querySelector('#freeze-btn').disabled)
  f.phone.once('dialog', dialog => dialog.accept())
  await f.phone.getByRole('button', {name: 'Remove Removed (guest)', exact: true}).click()
  await a.getByRole('heading', {name: 'Room ended', exact: true}).waitFor()
  await releasedMedia(a)
  await connected(b); await freeze(b)
  await b.locator('#annotation-overlay').click({position: {x: 120, y: 150}})
  await b.getByText(/Arrow placed \(1 total\)/).waitFor()
  await a.reload(); await a.getByText('You were removed from the room', {exact: true}).waitFor()
  await connected(b); await freeze(b)
  assert.equal(JSON.parse(await b.locator('#annotation-overlay').getAttribute('data-arrows')).length, 1)
})

test('JB04: HTML-like guest names render as text through request, approval and member list', {timeout: 40000}, async t => {
  const f = await session(t), name = '<img src=x>', {page} = await f.viewer(name, {}, false)
  assert.equal(await f.phone.locator('#join-request-text img').count(), 0)
  await f.phone.getByRole('button', {name: `Remove ${name} (guest)`, exact: true}).waitFor()
  assert.equal(await f.phone.locator('#phone-viewer-list img').count(), 0)
  assert.equal(await page.evaluate(() => window.__tracks.length), 0, 'Pending viewer must not request microphone before approval')
  await f.phone.getByRole('button', {name: 'Allow sharing', exact: true}).click(); await connected(page)
  await f.phone.getByText('1 watching', {exact: true}).waitFor()
  assert.equal(await f.phone.locator('#phone-viewer-list img').count(), 0)
  assert.equal(await page.locator('#expert-viewer-list').count(), 1)
  assert.equal(await page.locator('#expert-viewer-list img').count(), 0)
})
