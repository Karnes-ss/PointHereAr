// Chromium microbenchmark. Intercept every import locally, including Three.js.
// Optional --compare uses the original sources without changing the checkout.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'

const browser = await launchBrowser({headless: true})
const base = '1f66d2ec0bdea0ca5dd17f5e097c9540552cb958'
async function measure(ref) {
  const page = await browser.newPage()
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname.slice(1)
    if (url.hostname === 'cdn.jsdelivr.net') {
      await new Promise(resolve => setTimeout(resolve, 100))
      return route.fulfill({headers: {'Access-Control-Allow-Origin': '*'}, contentType: 'text/javascript',
        body: 'window.sdkOrder.push(' + JSON.stringify(path.split('/').pop()) + ')'})
    }
    if (!path) return route.fulfill({contentType: 'text/html', body:
      '<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script><canvas id="camera"></canvas><span id="tracking-pill"></span>'})
    if (!/^(src\/((client\/(phone|ar|shared)|shared|phone)\/)?[\w-]+|node_modules\/three\/build\/three\.(module|core))\.js$/.test(path)) return route.abort()
    const body = ref && path.startsWith('src/') ? execFileSync('git', ['show', ref + ':' + path]) : await readFile(path)
    await route.fulfill({contentType: 'text/javascript', body})
  })
  await page.goto('http://localhost/')
  const results = await page.evaluate(async ({rtc, legacy}) => {
    const phone = legacy ? '/src/phone' : '/src/client/phone'
    const THREE = await import('three')
    const {createPhoneCamera} = await import(phone + '/camera.js')
    const {createPhoneSpatial} = await import(phone + '/spatial.js')
    const {createPhoneUi} = await import(phone + '/ui.js')
    const {createPhoneFreeze} = await import(phone + '/freeze.js')
    const {indexWorldPoints, createFeatureAnchor} = await import(legacy ? '/src/feature-anchor.js' : '/src/client/ar/feature-anchor.js')
    const camera = new THREE.PerspectiveCamera()
    let pipeline
    const module = {pipelineModule() {}}
    window.XRExtras = {FullWindowCanvas: module, Loading: module, RuntimeError: module, PauseOnHidden: module}
    window.XR8 = {GlTextureRenderer: module, Threejs: {...module, xrScene: () => ({camera})},
      XrController: {...module, configure() {}, updateCameraProjectionMatrix() {}},
      addCameraPipelineModules(list) { pipeline = list.at(-1) }, run() { pipeline.onStart() }}
    const node = document.createElement('div')
    const s = {$: id => document.getElementById(id) || node, markers: [], acquireMicrophone() {}, startPeer() {}, shareStream() {}}
    Object.assign(s, createPhoneUi(s), createPhoneCamera(s), createPhoneSpatial(s, {
      getMode: () => s.mode, getTracking: () => s.tracking,
    }))
    window.sdkOrder = []
    const start = performance.now()
    await s.prepareAR()
    const startup = performance.now() - start
    await s.startAR()
    // Change positions every frame, sharing identical inputs across revisions.
    const frames = Array.from({length: 16}, (_, step) => ({processCpuResult: {reality: {
      trackingStatus: 'NORMAL',
      worldPoints: Array.from({length: 1024}, (_, id) => ({id, position: {
        x: (id % 32) / 32 + 0.01 * Math.sin(step + id), y: (id >> 5) / 32, z: -1 + step / 1000,
      }})),
    }}}))
    const initial = indexWorldPoints(frames[0].processCpuResult.reality.worldPoints)
    const run = n => { for (let i = 0; i < n; i++) pipeline.onUpdate(frames[i % frames.length]) }
    const results = []
    for (const count of [0, 1, 12]) {
      s.markers = Array.from({length: count}, (_, i) => {
        const basePosition = new THREE.Vector3(0.2 + i / 25, 0.5, -1)
        const object = new THREE.Object3D()
        object.position.copy(basePosition)
        return {object, basePosition, anchor: createFeatureAnchor(basePosition, initial)}
      })
      const pill = s.$('tracking-pill')
      const observer = new MutationObserver(() => {})
      observer.observe(pill, {childList: true})
      run(600)
      const writes = observer.takeRecords().length
      observer.disconnect()
      const timings = Array.from({length: 15}, () => {
        const start = performance.now()
        run(1000)
        return performance.now() - start
      }).sort((a, b) => a - b)
      results.push({count, writes, msPer1000: timings[7], positions: s.markers.map(m => m.object.position.toArray()), status: pill.textContent})
    }
    // Same 960 x 1280 textured source, real JPEG codec, no network or SLAM.
    s.canvas.width = 960; s.canvas.height = 1280
    const ctx = s.canvas.getContext('2d')
    for (let y = 0; y < 1280; y += 8) for (let x = 0; x < 960; x += 8) {
      ctx.fillStyle = 'hsl(' + (x * y % 360) + ' 60% 50%)'
      ctx.fillRect(x, y, 8, 8)
    }
    let resolve
    Object.assign(s, createPhoneFreeze(s, {getMode: () => 'simulate', sendResult: msg => resolve(msg)}))
    const sync = [], total = []
    let dataUrl
    for (let i = 0; i < 20; i++) {
      const finished = new Promise(done => { resolve = done })
      s.requestFreeze({id: i, from: 'viewer'})
      const start = performance.now()
      s.captureFreeze()
      const elapsed = performance.now() - start
      const msg = await finished
      if (i >= 5) { sync.push(elapsed); total.push(performance.now() - start) }
      dataUrl = msg.image
    }
    const median = values => values.sort((a, b) => a - b)[7].toFixed(2)
    // Use the app's signaling and canvas capture, local ICE only. Counting
    // decoded frames avoids mistaking capture requests for delivered video.
    async function loopback() {
      const {createPeer} = await import(legacy ? '/src/room.js' : '/src/client/shared/room.js')
      const video = document.createElement('video')
      video.muted = true
      document.body.append(video)
      const noop = () => {}
      const sender = createPeer(signal => receiver.receive(signal), noop, noop, [])
      const receiver = createPeer(signal => sender.receive(signal), stream => {
        video.srcObject = stream
        video.play()
      }, noop, [])
      s.frozen = null
      s.pendingAnnotations = []
      s.relayTargets = () => []
      s.connections = new Map([['viewer', {id: 'viewer', peer: sender}]])
      s.approved = true
      let frame, ticks = 0, copies = 0, resumed = false
      const copy = s.sharedContext.drawImage.bind(s.sharedContext)
      s.sharedContext.drawImage = (...args) => { copies++; copy(...args) }
      function draw() {
        ctx.fillStyle = resumed ? '#00ff00' : ticks++ % 2 ? '#fff' : '#000'
        ctx.fillRect(0, 0, 200, 200)
        s.updateSharedFrame()
        frame = requestAnimationFrame(draw)
      }
      draw()
      const sleep = ms => new Promise(done => setTimeout(done, ms))
      try {
        sender.addStream(s.stream)
        await sender.offer()
        const deadline = performance.now() + 10000
        while (!video.videoWidth && performance.now() < deadline) await sleep(50)
        if (!video.videoWidth) throw new Error('No WebRTC video')
        await sleep(1000)
        const decoded = () => video.getVideoPlaybackQuality().totalVideoFrames
        const before = decoded(), started = performance.now()
        await sleep(5000)
        const fps = ((decoded() - before) * 1000 / (performance.now() - started)).toFixed(2)
        const width = video.videoWidth, height = video.videoHeight
        const outbound = async () => [...(await sender.pc.getStats()).values()]
          .find(row => row.type === 'outbound-rtp' && row.kind === 'video')
        const firstTrack = s.stream.getVideoTracks()[0]
        s.frozen = {owner: 'viewer', id: 'bench'}
        await sleep(500)
        const initial = await outbound(), firstCopy = copies
        await sleep(3000)
        const last = await outbound()
        const freeze = {copies: copies - firstCopy, encoded: last.framesEncoded - initial.framesEncoded,
          payload: last.bytesSent - initial.bytesSent}
        // Count the first genuinely new image, not older frames still in the
        // decoder queue when the lock was released. The patch was monochrome.
        const pixel = document.createElement('canvas').getContext('2d', {willReadFrequently: true})
        const green = () => {
          pixel.drawImage(video, 0, 0, 48, 64)
          const [r, g, b] = pixel.getImageData(4, 4, 1, 1).data
          return g > Math.max(r, b) + 60
        }
        const resume = performance.now()
        resumed = true
        s.discardFreeze('viewer')
        while (!green() && performance.now() - resume < 3000) await sleep(10)
        if (!green() || s.stream.getVideoTracks()[0] !== firstTrack) throw new Error('Live track did not resume')
        return {width, height, fps, ...freeze, resumeMs: Math.round(performance.now() - resume)}
      } finally {
        cancelAnimationFrame(frame)
        sender.close(); receiver.close()
        s.stream.getTracks().forEach(track => track.stop())
      }
    }
    return {results, sdkOrder: window.sdkOrder, startup, sync: median(sync), total: median(total), dataUrl,
      video: rtc ? await loopback() : null}
  }, {rtc: process.argv.includes('--rtc'), legacy: Boolean(ref)})
  await page.close()
  return results
}

try {
  const prior = process.argv.includes('--compare') ? await measure(base) : null
  const current = await measure()
  assert.deepEqual(current.sdkOrder, ['xrextras.js', 'landing-page.js', 'xr.js'])
  if (prior) assert.ok(current.dataUrl === prior.dataUrl, 'JPEG bytes changed')
  if (current.video) assert.ok(current.video.copies > 0 && current.video.copies <= 16, 'keep a warm track at 5 fps under the still')
  console.table([prior, current].filter(Boolean).map(m => ({version: m === prior ? base : 'working',
    sdkMsAt100msPerScript: m.startup.toFixed(1), freezeSyncMs: m.sync, freezeTotalMs: m.total, dataUrlLength: m.dataUrl.length, ...m.video})))
  console.log('Chromium', browser.version(), 'onUpdate only, 1024 points, median of 15 x 1000 updates')
  console.table(current.results.map(({count, writes, msPer1000, positions, status}, i) => {
    const old = prior?.results[i]
    if (old) {
      assert.deepEqual(positions, old.positions)
      assert.equal(status, old.status)
    }
    assert.ok(writes <= 1)
    return {markers: count, beforeWrites: old?.writes, writes, beforeMs: old?.msPer1000.toFixed(2),
      ms: msPer1000.toFixed(2), speedup: old && (old.msPer1000 / msPer1000).toFixed(2)}
  }))
} finally { await browser.close() }
