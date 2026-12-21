import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})
const contexts = []
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate, message, timeout = 10_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return
    await wait(20)
  }
  throw new Error(message)
}

async function pair({relay = false, denyMicrophone = false} = {}) {
  const phoneContext = await browser.newContext({permissions: ['camera', 'microphone']})
  const expertContext = await browser.newContext({permissions: ['camera', 'microphone']})
  contexts.push(phoneContext, expertContext)
  await signInContext(phoneContext, baseUrl)
  for (const context of [phoneContext, expertContext]) {
    await context.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({status: 200, contentType: 'text/javascript', body: 'window.XR8 = {}'}))
    await context.addInitScript(deny => {
      window.__pcs = []
      window.__iceCalls = []
      window.__offerOptions = []
      window.__roomSockets = []
      const NativeSocket = window.WebSocket
      window.WebSocket = new Proxy(NativeSocket, {
        construct(Target, args) {
          const socket = new Target(...args)
          if (new URL(socket.url).pathname === '/ws') window.__roomSockets.push(socket)
          return socket
        },
      })
      const NativePeer = window.RTCPeerConnection
      window.RTCPeerConnection = new Proxy(NativePeer, {
        construct(Target, args) {
          const pc = new Target(...args)
          const index = window.__pcs.length
          const addIceCandidate = pc.addIceCandidate.bind(pc)
          pc.addIceCandidate = candidate => {
            window.__iceCalls.push({index, candidate: candidate?.candidate})
            return addIceCandidate(candidate)
          }
          const createOffer = pc.createOffer.bind(pc)
          pc.createOffer = async (...offerArgs) => {
            window.__offerOptions.push(offerArgs[0])
            if (window.__holdNextOffer) {
              window.__holdNextOffer = false
              await new Promise(resolve => { window.__releaseOffer = resolve })
            }
            return createOffer(...offerArgs)
          }
          window.__pcs.push(pc)
          return pc
        },
      })
      window.__denyMicrophone = deny
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = constraints => {
        if (constraints.audio && window.__denyMicrophone) return Promise.reject(new DOMException('Test microphone permission denied', 'NotAllowedError'))
        return getUserMedia(constraints)
      }
    }, denyMicrophone)
  }
  const phone = await phoneContext.newPage(), expert = await expertContext.newPage()
  const sent = {phone: [], expert: []}, received = {phone: [], expert: []}
  for (const [role, page] of [['phone', phone], ['expert', expert]]) {
    page.setDefaultTimeout(12_000)
    page.setDefaultNavigationTimeout(15_000)
    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== '/ws') return
      for (const [event, target] of [['framesent', sent], ['framereceived', received]]) socket.on(event, ({payload}) => {
        try { target[role].push(JSON.parse(String(payload))) } catch {}
      })
    })
  }
  await phone.goto(`${baseUrl}/phone.html?simulate=1${relay ? '&relay=1' : ''}`)
  await phone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  await phone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const code = (await phone.locator('#room-code').textContent()).trim()
  await openViewer(expert, `${baseUrl}/expert.html?room=${code}`)
  if (relay) {
    // Start the test clock just before approval starts the media timers.
    await phone.locator('#join-request:not(.hidden)').waitFor()
    await phone.clock.install()
    await expert.clock.install()
  }
  try { await phone.getByRole('button', {name: 'Allow sharing', exact: true}).click() }
  catch (error) {
    console.error('Approval diagnostics:', JSON.stringify({received: received.phone,
      page: await phone.evaluate(() => ({status: document.querySelector('#phone-status')?.textContent,
        request: document.querySelector('#join-request')?.outerHTML, socket: window.__roomSockets.at(-1)?.readyState}))}))
    await phone.screenshot({path: 'test-results/media-approval-failure.png'})
    throw error
  }
  await until(() => received.phone.some(msg => msg.type === 'media-ready'), 'Phone did not receive the initial media-ready')
  return {phone, expert, phoneContext, expertContext, sent, received}
}

async function connected({phone, expert}, changed = false) {
  for (const page of [phone, expert]) await page.waitForFunction(requireChanged => {
    const audio = document.querySelector('#remote-audio')?.srcObject?.getAudioTracks()[0]
    return window.__pcs.at(-1)?.connectionState === 'connected' && audio?.readyState === 'live' && (!requireChanged || audio !== window.__oldAudioTrack)
  }, changed, {timeout: 15_000})
  await expert.waitForFunction(requireChanged => {
    const video = document.querySelector('#live-video')
    const track = video.srcObject?.getVideoTracks()[0]
    return video.videoWidth > 0 && track?.readyState === 'live' && !video.classList.contains('hidden') && (!requireChanged || track !== window.__oldVideoTrack)
  }, changed, {timeout: 15_000})
  await phone.locator('#retry-media-phone').waitFor({state: 'hidden'})
  await expert.locator('#retry-media-expert').waitFor({state: 'hidden'})
}

async function freezeCount(expert) {
  await expert.getByRole('button', {name: 'Freeze', exact: true}).click()
  await expert.getByText('Frozen · Tap where you want to point', {exact: true}).waitFor()
  return JSON.parse(await expert.locator('#annotation-overlay').getAttribute('data-arrows')).length
}

async function failLatest(page) {
  await page.evaluate(() => {
    const pc = window.__pcs.at(-1)
    if (!pc) throw new Error('No peer to fail')
    // Keep the peer failed until the app replaces it.
    Object.defineProperty(pc, 'connectionState', {configurable: true, value: 'failed'})
    pc.dispatchEvent(new Event('connectionstatechange'))
  })
}

try {
  const live = await pair()
  await connected(live)
  assert.equal(await freezeCount(live.expert), 0)
  await live.expert.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await live.expert.getByText(/\(1 total\)/).waitFor()

  // A failure first looks for a new network path on the same connection: no new peer, no button press.
  const peersBefore = await Promise.all([live.phone, live.expert].map(page => page.evaluate(() => window.__pcs.length)))
  // Unlike failLatest, the failure lasts until the repair starts, as a real one would.
  await live.phone.getByRole('button', {name: 'Hide controls', exact: true}).click()
  await live.phone.evaluate(() => {
    const pc = window.__pcs.at(-1)
    Object.defineProperty(pc, 'connectionState', {configurable: true, value: 'failed'})
    pc.dispatchEvent(new Event('connectionstatechange'))
  })
  await live.phone.waitForFunction(() => window.__offerOptions.some(options => options?.iceRestart), null, {timeout: 5000})
  await live.phone.getByRole('button', {name: 'Hide controls', exact: true}).waitFor()
  await live.phone.evaluate(() => { delete window.__pcs.at(-1).connectionState })
  await live.phone.locator('#retry-media-phone').waitFor({state: 'hidden', timeout: 15_000})
  assert.deepEqual(await Promise.all([live.phone, live.expert].map(page => page.evaluate(() => window.__pcs.length))), peersBefore, 'Repair keeps the existing connection')
  await connected(live)
  console.log('PASS: An ICE restart restores the existing connection and hides the retry button')

  for (const [page, button] of [[live.expert, '#retry-media-expert'], [live.phone, '#retry-media-phone']]) {
    const counts = []
    for (const participant of [live.phone, live.expert]) counts.push(await participant.evaluate(() => {
      window.__oldPc = window.__pcs.at(-1)
      window.__oldAudioTrack = document.querySelector('#remote-audio').srcObject?.getAudioTracks()[0]
      window.__oldVideoTrack = document.querySelector('#live-video')?.srcObject?.getVideoTracks()[0]
      return window.__pcs.length
    }))
    const obsoleteCandidate = live.sent.phone.find(msg => msg.type === 'signal' && msg.signal?.candidate)
    if (page === live.expert) {
      assert.ok(obsoleteCandidate?.mediaId, 'The previous round must identify its signaling messages')
      await live.phone.evaluate(() => { window.__holdNextOffer = true })
    }
    const retriesBefore = live.sent.phone.filter(msg => msg.type === 'media-retry').length
    await failLatest(page)
    await page.locator(button).waitFor({state: 'visible'})
    await page.locator(button).click()
    await page.locator(button).waitFor({state: 'hidden'})
    for (const [index, participant] of [live.phone, live.expert].entries()) await participant.waitForFunction(count => window.__pcs.length > count && window.__oldPc.signalingState === 'closed', counts[index], {timeout: 15_000})
    if (page === live.expert) {
      await live.phone.waitForFunction(() => typeof window.__releaseOffer === 'function')
      const previousSignals = live.received.expert.filter(msg => msg.type === 'signal').length
      await live.phone.evaluate(message => window.__roomSockets.at(-1).send(JSON.stringify(message)), obsoleteCandidate)
      await until(() => live.received.expert.filter(msg => msg.type === 'signal').length > previousSignals, 'Old-round candidate did not reach the expert')
      assert.equal(await live.expert.evaluate(({candidate, before}) => window.__iceCalls.some(call => call.index >= before && call.candidate === candidate), {candidate: obsoleteCandidate.signal.candidate.candidate, before: counts[1]}), false, 'A stale candidate must not be passed to the replacement peer before the new offer')
      await live.phone.evaluate(() => { const release = window.__releaseOffer; window.__releaseOffer = null; release() })
    }
    await connected(live, true)
    if (page === live.phone) assert.equal(live.sent.phone.filter(msg => msg.type === 'media-retry').length, retriesBefore + 1)
    assert.equal(await freezeCount(live.expert), 1, 'Media retry must keep existing annotations')
    await live.expert.getByRole('button', {name: 'Back to live', exact: true}).click()
  }
  console.log('PASS: Retry restores video and two-way audio without losing annotations')

  const concurrentCounts = await Promise.all([live.phone, live.expert].map(page => page.evaluate(() => {
    window.__oldPc = window.__pcs.at(-1)
    window.__oldAudioTrack = document.querySelector('#remote-audio').srcObject?.getAudioTracks()[0]
    window.__oldVideoTrack = document.querySelector('#live-video')?.srcObject?.getVideoTracks()[0]
    return window.__pcs.length
  })))
  await Promise.all([failLatest(live.phone), failLatest(live.expert)])
  await live.phone.locator('#retry-media-phone').waitFor({state: 'visible'})
  await live.expert.locator('#retry-media-expert').waitFor({state: 'visible'})
  // Dispatch both clicks before either side receives the new media-ready.
  await Promise.all([
    live.phone.locator('#retry-media-phone').dispatchEvent('click'),
    live.expert.locator('#retry-media-expert').dispatchEvent('click'),
  ])
  for (const [index, page] of [live.phone, live.expert].entries()) await page.waitForFunction(count => window.__pcs.length > count && window.__oldPc.signalingState === 'closed', concurrentCounts[index], {timeout: 15_000})
  await connected(live, true)
  await wait(200)
  for (const page of [live.phone, live.expert]) {
    assert.equal(await page.evaluate(() => window.__pcs.filter(pc => pc.signalingState !== 'closed').length), 1, 'Concurrent retry must leave only one current peer')
    assert.equal(await page.getByText('Something went wrong. Please refresh the page', {exact: true}).count(), 0)
  }
  assert.equal(await freezeCount(live.expert), 1, 'Simultaneous retry must also preserve annotations')
  await live.expert.getByRole('button', {name: 'Back to live', exact: true}).click()
  console.log('PASS: Concurrent retries leave one working connection and preserve annotations')

  const peerCount = await live.expert.evaluate(() => window.__pcs.length)
  for (let i = 0; i < 3; i++) {
    assert.equal(await freezeCount(live.expert), 1)
    await live.expert.locator('#live-btn').click()
  }
  await connected(live)
  assert.equal(await live.expert.evaluate(() => window.__pcs.length), peerCount)
  console.log('PASS: Three freeze cycles reuse the connection and keep annotations')

  // Stop inbound video without disconnecting ICE.
  await live.expert.locator('#mute-expert').click()
  assert.equal(await freezeCount(live.expert), 1)
  const previousPeers = await live.expert.evaluate(() => {
    window.mutedMic = window.__pcs.at(-1).getSenders().find(s => s.track?.kind === 'audio').track
    document.querySelector('#live-video').srcObject.getVideoTracks()[0].stop()
    return window.__pcs.length
  })
  await live.expert.locator('#live-btn').click()
  await live.expert.waitForFunction(n => window.__pcs.length > n, previousPeers, {timeout: 6000})
  await connected(live)
  assert.equal(await live.expert.evaluate(() => window.__pcs.length), previousPeers + 1)
  assert.ok(await live.expert.evaluate(() => !window.mutedMic.enabled &&
    window.__pcs.at(-1).getSenders().some(s => s.track === window.mutedMic)))
  assert.equal(await freezeCount(live.expert), 1)
  await live.expert.locator('#live-btn').click()
  console.log('PASS: Video recovers after the receive track ends, preserving mute and annotations')

  const slow = await pair({relay: true, denyMicrophone: true})
  await slow.expert.getByText('Slow connection, video may be choppy', {exact: true}).waitFor()
  await slow.expert.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2; canvas.height = 2
    canvas.getContext('2d').fillRect(0, 0, 2, 2)
    const stream = canvas.captureStream(1)
    window.__artificialTrack = stream.getVideoTracks()[0]
    window.__pcs.at(-1).ontrack({streams: [stream], track: window.__artificialTrack})
  })
  await wait(100)
  assert.equal(await slow.expert.getByText('You’re connected. Click “Freeze” to point at something', {exact: true}).count(), 0, 'An early track event must not claim the video is connected')
  assert.notEqual(await slow.expert.locator('#video-status').textContent(), 'Live')
  await slow.expert.evaluate(() => window.__artificialTrack.stop())
  assert.equal(await slow.phone.locator('#retry-media-phone').isHidden(), true)
  assert.equal(await slow.expert.locator('#retry-media-expert').isHidden(), true)
  // Run timer ticks rather than skipping over them, so the real server can answer heartbeat messages.
  await slow.phone.clock.runFor(16_000)
  await slow.expert.clock.runFor(16_000)
  await slow.phone.locator('#retry-media-phone').waitFor({state: 'visible'})
  await slow.expert.locator('#retry-media-expert').waitFor({state: 'visible'})
  await slow.phone.locator('#retry-mic-phone').waitFor({state: 'visible'})
  await slow.expert.locator('#enable-mic-expert').waitFor({state: 'visible'})
  assert.equal(await slow.phone.locator('#retry-mic-phone').isEnabled(), true)
  assert.equal(await slow.expert.locator('#enable-mic-expert').isEnabled(), true)
  for (const [page, button] of [[slow.phone, '#retry-mic-phone'], [slow.expert, '#enable-mic-expert']]) {
    await page.evaluate(() => { window.__denyMicrophone = false })
    await page.locator(button).click()
    await page.getByText('Microphone on', {exact: true}).waitFor()
  }
  console.log('PASS: After 15 seconds, retry is available alongside preview and microphone controls')

  const attemptsBefore = slow.received.phone.filter(msg => msg.type === 'media-ready').length
  await slow.expert.locator('#retry-media-expert').click()
  await until(() => slow.received.phone.filter(msg => msg.type === 'media-ready').length > attemptsBefore, 'Expert retry did not start a fresh media attempt')
  await slow.phone.locator('#retry-media-phone').waitFor({state: 'hidden'})
  await slow.expert.locator('#retry-media-expert').waitFor({state: 'hidden'})
  await slow.expertContext.setOffline(true)
  await slow.expert.evaluate(() => window.dispatchEvent(new Event('offline')))
  await slow.expert.locator('#connection-notice').getByText(/Connection lost\. Reconnecting/).waitFor()
  await slow.expert.clock.runFor(16_000)
  assert.equal(await slow.expert.locator('#retry-media-expert').isHidden(), true, 'Signaling loss cancels the media timeout')
  assert.equal(await slow.phone.locator('#retry-media-phone').isHidden(), true, 'Peer departure cancels the other media timeout')

  const approvalsBefore = slow.received.expert.filter(msg => msg.type === 'approved').length
  await slow.expertContext.setOffline(false)
  await slow.expert.evaluate(() => window.dispatchEvent(new Event('online')))
  await until(() => slow.received.expert.filter(msg => msg.type === 'approved').length > approvalsBefore, 'Room did not recover after signaling loss')
  await slow.phone.getByRole('button', {name: 'End room', exact: true}).click()
  await slow.phone.clock.runFor(200)
  await slow.phone.waitForURL(`${baseUrl}/`)
  await slow.expert.getByText('They ended sharing', {exact: true}).waitFor()
  await slow.expert.clock.runFor(16_000)
  assert.equal(await slow.expert.locator('#retry-media-expert').isHidden(), true, 'Ended rooms must not show a stale media retry')
  console.log('PASS: Retry, disconnect and leave clear stale prompts')
} finally {
  await Promise.all(contexts.map(context => context.close()))
  await browser.close()
}
