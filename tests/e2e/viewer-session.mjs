import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const base = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
const errors = []
async function context() {
  const context = await browser.newContext({permissions: ['camera', 'microphone']})
  await context.route('https://fonts.googleapis.com/**', route => route.abort())
  await context.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({status: 200, contentType: 'text/javascript', body: 'window.XR8 = {}'}))
  await context.route('**/api/share-origin', route => route.fulfill({json: {origin: 'https://share.example.test'}}))
  await context.addInitScript(() => {
    window.__pcs = []; window.__streams = []; window.__sent = []; window.__socketCount = 0
    window.WebSocket = new Proxy(WebSocket, {construct(Target, args) {
      const ws = new Target(...args)
      if (new URL(ws.url).pathname === '/ws') {
        window.__roomSocket = ws; window.__socketCount++
        ws.addEventListener('message', event => {
          const msg = JSON.parse(event.data)
          if (msg.type === 'joined') window.__participantId = msg.participantId
        })
        const send = ws.send.bind(ws)
        ws.send = data => { window.__sent.push(JSON.parse(data)); send(data) }
      }
      return ws
    }})
    window.RTCPeerConnection = new Proxy(RTCPeerConnection, {construct(Target, args) {
      const pc = new Target(...args); window.__pcs.push(pc); return pc
    }})
    if (!navigator.mediaDevices) return // Initial about:blank has no media APIs; app documents do.
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await getUserMedia(constraints); window.__streams.push(stream); return stream
    }
    navigator.clipboard.writeText = async text => { window.__copied = text }
  })
  context.on('page', page => { page.setDefaultTimeout(15_000); page.on('pageerror', error => errors.push(error.message)) })
  return context
}
async function live(page) {
  await page.waitForFunction(() => {
    const v = document.querySelector('#live-video')
    return v.videoWidth > 0 && !v.classList.contains('hidden') && v.srcObject?.getVideoTracks()[0]?.readyState === 'live'
  })
}
async function freeze(page) {
  await page.getByRole('button', {name: 'Freeze', exact: true}).click()
  await page.getByText('Frozen · Tap where you want to point', {exact: true}).waitFor()
}
try {
  const pc = await context(), ac = await context(), bc = await context(), cc = await context()
  const owner = await signInContext(ac, base)
  const phone = await pc.newPage(), a = await ac.newPage(), b = await bc.newPage(), c = await cc.newPage()
  await a.goto(`${base}/expert.html?create=1`)
  await a.locator('#invite-info:not(.hidden)').waitFor()
  const code = await a.locator('#invite-code').textContent()
  await phone.goto(`${base}/phone.html?room=${code}&simulate=1`)
  await phone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  await phone.getByRole('button', {name: 'Allow sharing', exact: true}).click()
  await live(a)
  await a.getByRole('button', {name: 'Invite others to watch', exact: true}).click()
  await a.waitForFunction(() => typeof window.__copied === 'string')
  assert.equal(await a.evaluate(() => window.__copied), `https://share.example.test/expert.html?room=${code}`)
  // own=1 without a credential is also a new viewer, never a client-side ownership gate.
  // The camera agreed when the creator joined, so viewers on the shared link come straight in and the phone is told
  await phone.getByRole('button', {name: 'Hide controls', exact: true}).click()
  await openViewer(b, `${base}/expert.html?room=${code}&own=1`)
  await phone.locator('#join-toast').getByText('Viewer 2 joined', {exact: true}).waitFor()
  await openViewer(c, `${base}/expert.html?room=${code}`)
  await phone.locator('#join-toast').getByText('Viewer 3 joined', {exact: true}).waitFor()
  assert.equal(await phone.locator('#phone-controls-toggle').getAttribute('aria-expanded'), 'false')
  await phone.getByRole('button', {name: 'Show controls', exact: true}).click()
  for (const page of [a, b, c]) {
    await live(page)
    await page.getByText('3 watching', {exact: true}).waitFor()
    try { await page.waitForFunction(() => {
      const audio = [...document.querySelectorAll('audio[data-voice-peer]')]
      return audio.length === 2 && audio.every(element => element.srcObject?.getAudioTracks()[0]?.readyState === 'live')
        && window.__pcs.filter(pc => pc.connectionState === 'connected' && pc.getTransceivers().every(t => t.receiver.track.kind === 'audio')).length === 2
    }) } catch (error) {
      console.error('Voice diagnostics:', JSON.stringify(await Promise.all([a, b, c].map(viewer => viewer.evaluate(() => ({
        id: window.__participantId, audio: [...document.querySelectorAll('audio[data-voice-peer]')].map(audio => ({id: audio.dataset.voicePeer,
          tracks: audio.srcObject?.getTracks().map(track => ({kind: track.kind, state: track.readyState}))})),
        pcs: window.__pcs.map(pc => ({state: pc.connectionState, ice: pc.iceConnectionState, signaling: pc.signalingState,
          local: pc.localDescription?.type, remote: pc.remoteDescription?.type, kinds: pc.getTransceivers().map(t => t.receiver.track.kind)})),
        signals: window.__sent.filter(msg => msg.type === 'viewer-signal').map(msg => ({to: msg.to, mediaId: msg.mediaId, type: msg.signal.description?.type || 'candidate'})),
      }))))))
      throw error
    }
    assert.equal(await page.evaluate(() => window.__sent.filter(msg => msg.type === 'viewer-signal' && msg.signal.description?.type === 'offer')
      .every(msg => window.__participantId < msg.to)), true, 'Only the smaller ID initiates viewer offers')
  }
  await phone.waitForFunction(() => [...document.querySelectorAll('audio[data-viewer-id]')].filter(element => element.srcObject?.getAudioTracks()[0]?.readyState === 'live').length === 3)
  assert.equal(await a.locator('#clear-expert').isVisible(), true)
  for (const page of [b, c]) assert.equal(await page.locator('#clear-expert').isHidden(), true)
  console.log('PASS: Shared invite, guest access, first-viewer approval, creator controls and three-way audio')

  await freeze(a)
  for (const page of [b, c]) await page.locator('#annotation-owner').getByText(`${owner.username} is annotating`, {exact: true}).waitFor()
  for (const page of [b, c]) assert.equal(await page.locator('#freeze-btn').isDisabled(), true)
  await c.evaluate(() => window.__roomSocket.send(JSON.stringify({type: 'freeze-request', id: 'busy-negative-check'})))
  await c.getByText(`${owner.username} is annotating. Please wait`, {exact: true}).waitFor()
  assert.equal(await a.locator('#freeze-stage').isVisible(), true)
  await a.getByRole('button', {name: 'Back to live', exact: true}).click()
  await b.waitForFunction(() => !document.querySelector('#freeze-btn').disabled)
  await freeze(b)
  await c.locator('#annotation-owner').getByText('Viewer 2 is annotating', {exact: true}).waitFor()
  await b.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await b.getByText(/\(1 total\)/).waitFor()
  await a.getByRole('button', {name: 'Clear all', exact: true}).click()
  await phone.getByText('Annotations cleared', {exact: true}).waitFor()
  await c.getByText('They cleared all annotations', {exact: true}).waitFor()
  await freeze(a)
  assert.deepEqual(JSON.parse(await a.locator('#annotation-overlay').getAttribute('data-arrows')), [])
  await c.locator('#expert-viewer-count').click()
  for (const [width, height] of [[1280, 720], [320, 844], [390, 844], [844, 390]]) {
    await c.setViewportSize({width, height}); await c.waitForTimeout(600)
    const dock = await c.locator('.dock').boundingBox(), status = await c.locator('.status-bar').boundingBox()
    assert.ok(status.y + status.height <= dock.y || status.x + status.width <= dock.x || dock.x + dock.width <= status.x,
      `Status must not cover the toolbar at ${width}`)
    for (const box of [dock, status, await c.locator('#expert-viewers').boundingBox()]) assert.ok(box.x >= -1 && box.x + box.width <= width + 1)
    assert.equal(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
    await c.screenshot({path: `test-results/viewer-session-${width}.png`})
  }
  await a.getByRole('button', {name: 'Back to live', exact: true}).click()
  console.log('PASS: Exclusive annotation control, busy notices, handoff, creator-only clear and narrow landscape toolbar layout')

  await pc.setOffline(true)
  await phone.evaluate(() => window.dispatchEvent(new Event('offline')))
  for (const page of [a, b, c]) {
    await page.waitForFunction(() => document.body.dataset.stage === 'lobby')
    assert.equal(await page.evaluate(() => window.__pcs.filter(pc => pc.connectionState === 'connected'
      && pc.getTransceivers().every(t => t.receiver.track.kind === 'audio')).length), 2)
  }
  await pc.setOffline(false)
  await phone.evaluate(() => window.dispatchEvent(new Event('online')))
  for (const page of [a, b, c]) await live(page)
  console.log('PASS: Viewer audio survives a brief phone outage and video reconnects for each viewer')

  await c.evaluate(() => {
    const mesh = window.__pcs.find(pc => pc.getTransceivers().every(t => t.receiver.track.kind === 'audio'))
    Object.defineProperty(mesh, 'connectionState', {configurable: true, get: () => 'failed'})
    mesh.onconnectionstatechange(new Event('connectionstatechange'))
  })
  await c.getByText('No audio', {exact: true}).waitFor()
  assert.equal(await c.locator('#retry-media-expert').isHidden(), true)
  await live(c)
  await phone.locator('#phone-viewer-count').click()
  phone.once('dialog', dialog => dialog.accept())
  await phone.getByRole('button', {name: 'Remove Viewer 3', exact: true}).click()
  await c.getByText('You were removed from the room', {exact: true}).waitFor()
  await c.waitForFunction(() => window.__pcs.every(pc => pc.signalingState === 'closed')
    && window.__streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')))
  assert.equal(await c.locator('audio[data-voice-peer]').count(), 0)
  await c.waitForTimeout(1200)
  assert.equal(await c.evaluate(() => window.__socketCount), 1, 'Removed viewer never reconnects')
  await phone.getByText('2 watching', {exact: true}).waitFor()
  await ac.close()
  await phone.getByText('1 watching', {exact: true}).waitFor()
  await live(b)
  await b.waitForFunction(() => document.querySelectorAll('audio[data-voice-peer]').length === 0)
  await freeze(b)
  await b.getByRole('button', {name: 'Back to live', exact: true}).click()
  await phone.getByRole('button', {name: 'End room', exact: true}).click()
  await b.getByText('They ended sharing', {exact: true}).waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS: Per-member audio warnings, media shutdown on removal, room continuity after creator exit and termination by phone')
} finally { await browser.close() }
