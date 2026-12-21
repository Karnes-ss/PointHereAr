// Same peer, varying the release phase within the frozen 200 ms interval.
// Use --arrow --release-delay=120 to exercise the success/release round trip.
// Use --json for per-release measurements. No microphone, camera or STUN.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'

const rounds = Number(process.argv.find(arg => arg.startsWith('--rounds='))?.split('=')[1] || 24)
const arrow = process.argv.includes('--arrow')
const releaseDelay = Number(process.argv.find(arg => arg.startsWith('--release-delay='))?.split('=')[1] || 0)
const flat = process.argv.includes('--flat')
assert.ok(Number.isInteger(rounds) && rounds > 0)
assert.ok(Number.isFinite(releaseDelay) && releaseDelay >= 0 && releaseDelay <= 1500 && (arrow || !releaseDelay))
const browser = await launchBrowser({headless: true})
try {
  const page = await browser.newPage()
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname.slice(1)
    if (!path) return route.fulfill({contentType: 'text/html', body:
      '<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script><video muted autoplay playsinline></video><canvas width="960" height="1280" hidden></canvas>'})
    if (!/^(src\/(client\/(phone|ar|shared)|shared)\/[\w-]+|node_modules\/three\/build\/three\.(module|core))\.js$/.test(path)) return route.abort()
    await route.fulfill({contentType: 'text/javascript', body: await readFile(path)})
  })
  await page.goto('http://localhost/')
  const result = await page.evaluate(async ({rounds, arrow, releaseDelay, flat}) => {
    const {createPhoneCamera} = await import('/src/client/phone/camera.js')
    const {createPhoneFreeze} = await import('/src/client/phone/freeze.js')
    const {createPhoneMarkers} = await import('/src/client/phone/markers.js')
    const {createPeer} = await import('/src/client/shared/room.js')
    const video = document.querySelector('video'), canvas = document.querySelector('canvas')
    const noop = () => {}, sleep = ms => new Promise(done => setTimeout(done, ms))
    const s = {$: id => id === 'camera' ? canvas : document.body, shareStream: noop, status: noop,
      relayTargets: () => [], approved: true}
    const options = {getMode: () => 'simulate', sendResult(msg) {
      if (!msg.ok || msg.kind !== 'arrow' || msg.id !== s.frozen?.id) throw new Error(JSON.stringify(msg))
    }}
    Object.assign(s, createPhoneCamera(s), createPhoneFreeze(s, options), createPhoneMarkers(s, options))
    s.running = true
    const sender = createPeer(signal => receiver.receive(signal), noop, noop, [])
    const receiver = createPeer(signal => sender.receive(signal), stream => { video.srcObject = stream }, noop, [])
    s.connections = new Map([['viewer', {id: 'viewer', peer: sender}]])
    const ctx = canvas.getContext('2d')
    for (let y = 0; y < 1280; y += 8) for (let x = 0; x < 960; x += 8) {
      ctx.fillStyle = flat ? '#888' : 'hsl(' + (x * y % 360) + ' 60% 50%)'
      ctx.fillRect(x, y, 8, 8)
    }
    const sample = document.createElement('canvas').getContext('2d', {willReadFrequently: true})
    const rows = []
    let raf, callback, copies = 0, ticks = 0, trial, lastCopy, idleCopies = 0
    const copy = s.sharedContext.drawImage.bind(s.sharedContext)
    s.sharedContext.drawImage = (...args) => {
      copy(...args)
      lastCopy = performance.now()
      if (trial) trial.firstCopy ??= lastCopy
      if (s.frozen && !trial) idleCopies++
      copies++
    }
    function draw() {
      ctx.fillStyle = trial ? '#00ff00' : ticks++ % 2 ? '#fff' : '#000'
      ctx.fillRect(0, 0, 200, 200)
      // Mark the first new copy blue, and all later copies red.
      ctx.fillStyle = trial && !trial.firstCopy ? '#0000ff' : '#ff0000'
      ctx.fillRect(200, 0, 160, 160)
      s.updateSharedFrame()
      raf = requestAnimationFrame(draw)
    }
    function inspect(now, metadata) {
      callback = video.requestVideoFrameCallback(inspect)
      if (!trial?.firstCopy || trial.display) return
      sample.drawImage(video, 0, 0, 48, 64)
      const [r, g, b] = sample.getImageData(4, 4, 1, 1).data
      if (g < Math.max(r, b) + 60) return
      const [red, , blue] = sample.getImageData(14, 4, 1, 1).data
      Object.assign(trial, {display: metadata.presentationTime, receive: metadata.receiveTime, width: metadata.width,
        decode: metadata.processingDuration * 1000, first: blue > red})
    }
    const stats = async () => [...(await sender.pc.getStats()).values()]
      .find(row => row.type === 'outbound-rtp' && row.kind === 'video')
    try {
      draw()
      const deadline = performance.now() + 10000
      while (!s.stream && performance.now() < deadline) await sleep(20)
      if (!s.stream) throw new Error('no captured video')
      const track = s.stream.getVideoTracks()[0]
      sender.addStream(s.stream)
      await sender.offer()
      while (!video.videoWidth && performance.now() < deadline) await sleep(50)
      if (!video.videoWidth) throw new Error('no loopback video')
      callback = video.requestVideoFrameCallback(inspect)
      await sleep(2500)
      const source = [s.sharedCanvas.width, s.sharedCanvas.height]
      const received = [video.videoWidth, video.videoHeight]
      let sentBytes = 0, encoded = 0, frozenMs = 0
      for (let i = 0; i < rounds; i++) {
        s.frozen = {owner: 'viewer', id: i, pose: s.snapshotPose()}
        const initial = await stats()
        await sleep(800 + (i * 73 % 200))
        const last = await stats()
        sentBytes += last.bytesSent - initial.bytesSent
        encoded += last.framesEncoded - initial.framesEncoded
        frozenMs += last.timestamp - initial.timestamp
        const start = performance.now()
        trial = {gap: start - lastCopy}
        if (arrow) {
          s.annotate({from: 'viewer', id: i, x: 0.5, y: 0.5})
          if (s.markers.length !== i + 1) throw new Error('arrow failed')
          // Delay only the returning release message. The RTC peer stays local.
          if (releaseDelay) await sleep(releaseDelay)
        }
        s.discardFreeze('viewer')
        while (!trial.display && performance.now() - start < 2500) await sleep(8)
        if (!trial.display || s.stream.getVideoTracks()[0] !== track) {
          throw new Error('failed to resume on same track ' + JSON.stringify({i, trial, copies, callback, received, paused: video.paused, time: video.currentTime}))
        }
        const after = await stats()
        rows.push({gap: trial.gap, draw: trial.firstCopy - start, first: trial.first,
          width: trial.width, priorWidth: last.frameWidth, keyFrames: after.keyFramesEncoded - last.keyFramesEncoded,
          bytes: after.bytesSent - last.bytesSent, encMs: (after.totalEncodeTime - last.totalEncodeTime) * 1000,
          bitrate: last.targetBitrate, sent: after.framesSent - last.framesSent,
          toReceiver: trial.receive - trial.firstCopy, decode: trial.decode,
          playout: trial.display - trial.receive, total: trial.display - start})
        trial = null
        await sleep(320)
      }
      return {source, received, copies, idleCopies, frozenMs, sentBytes, encoded, rows}
    } finally {
      cancelAnimationFrame(raf)
      video.cancelVideoFrameCallback(callback)
      sender.close(); receiver.close()
      s.stream?.getTracks().forEach(t => t.stop())
    }
  }, {rounds, arrow, releaseDelay, flat})
  assert.deepEqual(result.source, [720, 960])
  assert.equal(result.rows.length, rounds)
  assert.ok(result.rows.every(r => r.total > 0 && Number.isFinite(r.toReceiver) && Number.isFinite(r.playout)),
    'Chromium must supply WebRTC receive and presentation timestamps')
  const summary = {chromium: browser.version(), arrow, releaseDelay, flat, ...result, missed: result.rows.filter(r => !r.first).length}
  if (process.argv.includes('--json')) console.log(JSON.stringify(summary, (_, n) => typeof n === 'number' ? Math.round(n * 100) / 100 : n))
  else {
    console.table(['draw', 'toReceiver', 'decode', 'playout', 'total'].map(stage => {
      const sorted = result.rows.map(row => row[stage]).sort((a, b) => a - b)
      const ms = p => sorted[Math.ceil(rounds * p) - 1].toFixed(1)
      return {stage, p50: ms(0.5), p95: ms(0.95), max: ms(1)}
    }))
    console.log({...summary, rows: rounds})
  }
} finally { await browser.close() }
