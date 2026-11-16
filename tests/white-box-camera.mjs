import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {clock, replaceGlobal, element, deferred} from './helpers/white-box.mjs'

// glass-tone creates its sampling canvas when imported; camera tests use their own canvases.
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
globalThis.document = {createElement: () => ({getContext: () => ({})})}
const {createPhoneCamera} = await import('../src/phone/camera.js')
if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
else delete globalThis.document

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
function fixture(t) {
  const time = clock(t), nodes = new Map(), scripts = [], sent = [], messages = [], frames = []
  const context = () => ({draws: [], drawImage(...args) { this.draws.push(args) },
    fillRect() {}, save() {}, restore() {}, translate() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() {}, fill() {}, arc() {}, fillText() {}})
  const node = () => ({...element(), dataset: {}, width: 320, height: 240, clientWidth: 320, clientHeight: 240,
    events: {}, ctx: context(), getContext() { return this.ctx },
    addEventListener(name, fn) { this.events[name] = fn }, setPointerCapture(id) { this.captured = id },
    remove() { this.removed = true }, toDataURL: () => 'data:image/jpeg;base64,YQ=='})
  const win = {events: {}, addEventListener(name, fn) { this.events[name] = fn }}
  replaceGlobal(t, 'window', win)
  replaceGlobal(t, 'document', {createElement: node, head: {append: script => scripts.push(script)}})
  replaceGlobal(t, 'Image', class {})
  replaceGlobal(t, 'performance', {now: time.now})
  replaceGlobal(t, 'requestAnimationFrame', fn => frames.push(fn))
  replaceGlobal(t, 'isSecureContext', true)
  replaceGlobal(t, 'location', {reload: t.mock.fn()})
  t.mock.method(console, 'error', () => {})
  t.mock.method(console, 'warn', () => {})
  const s = {$: id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id) },
    status: msg => messages.push(msg), pill: t.mock.fn(), acquireMicrophone: t.mock.fn(async () => {}),
    updateApprovalButton: t.mock.fn(), updateCameraLabel: t.mock.fn(), startPeer: t.mock.fn(),
    shareStream: t.mock.fn(), animateDrops: t.mock.fn(), captureFreeze: t.mock.fn(),
    updateSpatialMarkers: t.mock.fn(), flushPendingAnnotations: t.mock.fn(), pendingAnnotations: [], markers: [],
    send: msg => sent.push(msg), relayTargets: () => ['A']}
  Object.assign(s, createPhoneCamera(s))
  const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene(), module = {pipelineModule: () => ({})}
  let pipeline, runOptions
  win.XRExtras = Object.fromEntries(['FullWindowCanvas', 'Loading', 'RuntimeError', 'PauseOnHidden'].map(key => [key, module]))
  win.XR8 = {GlTextureRenderer: module, Threejs: {...module, xrScene: () => ({camera, scene})},
    XrController: {...module, configure: t.mock.fn(), updateCameraProjectionMatrix: t.mock.fn()},
    addCameraPipelineModules: list => { pipeline = list.find(m => m.name === 'remote-guidance') },
    run: options => { runOptions = options }, stop: t.mock.fn()}
  return {s, time, scripts, sent, messages, frames, camera, scene, pipeline: () => pipeline, runOptions: () => runOptions}
}

test('WC01: compatibility accepts missing SDK checks and handles false/throwing checks', t => {
  const {s} = fixture(t)
  assert.equal(s.supportsSpatialAR(), true)
  window.XR8.XrConfig = {device: () => ({MOBILE_AND_HEADSETS: 'mobile'})}
  window.XR8.XrDevice = {isDeviceBrowserCompatible: options => { assert.deepEqual(options, {allowedDevices: 'mobile'}); return false }}
  assert.equal(s.supportsSpatialAR(), false)
  window.XR8.XrDevice.isDeviceBrowserCompatible = () => { throw new Error('SDK not ready') }
  assert.equal(s.supportsSpatialAR(), true)
})

for (const outcome of ['load', 'error', 'timeout']) test(`WC02/${outcome}: script completion clears its deadline`, async t => {
  const {s, scripts, time} = fixture(t)
  const promise = s.loadScript('https://example.invalid/xr.js', true)
  const script = scripts[0]
  assert.equal(script.src, 'https://example.invalid/xr.js')
  assert.equal(script.crossOrigin, 'anonymous'); assert.equal(script.dataset.preloadChunks, 'slam')
  if (outcome === 'load') { script.onload(); await promise }
  else {
    const rejected = assert.rejects(promise, outcome === 'error' ? /Couldn’t load/ : /too long/)
    if (outcome === 'error') script.onerror()
    else {
      time.advance(29999); assert.notEqual(script.removed, true)
      time.advance(1); assert.equal(script.removed, true)
      script.onload() // A late CDN reply cannot turn a rejected load into success.
    }
    await rejected
  }
  assert.equal(time.timers.size, 0)
})

test('WC03: SDK preparation waits for xrloaded, then enables camera and sharing', async t => {
  const {s} = fixture(t), xr = window.XR8, loads = []
  delete window.XR8
  s.loadScript = async (...args) => loads.push(args)
  const preparing = s.prepareAR(); await flush()
  assert.equal(s.arReady, false); assert.equal(s.$('start-ar').disabled, true)
  window.XR8 = xr; window.events.xrloaded(); await preparing
  assert.equal(loads.length, 3); assert.equal(loads[2][1], true)
  assert.equal(s.arReady, true); assert.equal(s.$('start-ar').textContent, 'Open camera')
  assert.equal(s.$('start-ar').disabled, false)
  assert.equal(s.updateApprovalButton.mock.callCount(), 1)
})

for (const stage of [1, 2, 3]) test(`WC04/SDK${stage}: download failure offers refresh without enabling sharing`, async t => {
  const {s} = fixture(t); let loads = 0
  s.loadScript = async () => { if (++loads === stage) throw new Error('offline') }
  await s.prepareAR()
  assert.equal(loads, stage); assert.equal(s.arReady, false); assert.equal(s.arPreparationFailed, true)
  assert.equal(s.$('retry-camera').classList.contains('hidden'), false)
  s.$('start-ar').onclick(); assert.equal(location.reload.mock.callCount(), 1)
})

test('WC05: missing xrloaded times out; incompatible device keeps simulation status', async t => {
  const {s, time, messages} = fixture(t)
  s.loadScript = async () => {}; delete window.XR8
  const preparing = s.prepareAR(); await flush()
  time.advance(29999); await flush(); assert.equal(s.arPreparationFailed, false)
  time.advance(1); await preparing; assert.equal(s.arPreparationFailed, true)
  s.arPreparationFailed = false; window.XR8 = {}; s.supportsSpatialAR = () => false; s.mode = 'simulate'
  const count = messages.length
  await s.prepareAR()
  assert.equal(s.arReady, false); assert.equal(s.arCompatible, false)
  assert.equal(s.$('start-ar').disabled, true); assert.equal(messages.length, count)
})

for (const state of ['ended', 'running']) test(`WC06/${state}: late preparation failure does not replace current status`, async t => {
  const {s, messages} = fixture(t), gate = deferred()
  s.loadScript = () => gate.promise
  const preparing = s.prepareAR()
  if (state === 'ended') s.terminalMessage = 'Room ended'
  else s.running = true
  gate.reject(new Error('offline')); await preparing
  assert.equal(s.arPreparationFailed, false); assert.deepEqual(messages, [])
})

for (const guard of ['running', 'terminalMessage', 'arCompatible', 'arReady', 'secure']) test(`WC07/${guard}: camera start guard avoids hardware and engine calls`, async t => {
  const {s, runOptions} = fixture(t); s.arReady = true
  if (guard === 'secure') globalThis.isSecureContext = false
  else s[guard] = guard === 'running' || guard === 'terminalMessage' ? true : false
  await s.startAR()
  assert.equal(s.acquireMicrophone.mock.callCount(), 0); assert.equal(runOptions(), undefined)
})

test('WC08: room ending during microphone permission prevents AR startup', async t => {
  const {s, time, runOptions} = fixture(t), gate = deferred(); s.arReady = true
  s.acquireMicrophone = () => gate.promise
  const starting = s.startAR(); s.terminalMessage = 'Room ended'; gate.resolve(); await starting
  assert.equal(s.running, false); assert.equal(runOptions(), undefined); assert.equal(time.timers.size, 0)
})

for (const failure of ['timeout', 'camera', 'throw', 'reject', 'exception']) test(`WC09/${failure}: failed startup cannot be revived by a late onStart`, async t => {
  const {s, time, pipeline, messages} = fixture(t); s.arReady = true
  if (failure === 'throw') window.XR8.run = () => { throw new Error('engine') }
  if (failure === 'reject') window.XR8.run = () => Promise.reject(new Error('engine'))
  await s.startAR(); await flush()
  if (failure === 'timeout') {
    time.advance(24999); assert.equal(s.arAttemptFailed, false)
    time.advance(1)
  }
  if (failure === 'camera') pipeline().onCameraStatusChange({status: 'failed'})
  if (failure === 'exception') pipeline().onException(new Error('engine'))
  assert.equal(s.arAttemptFailed, true); assert.equal(s.$('approve-join').disabled, true)
  const count = messages.length
  pipeline().onStart(); s.failARStart('duplicate')
  assert.equal(s.running, false); assert.equal(s.startPeer.mock.callCount(), 0)
  assert.equal(messages.length, count); assert.equal(time.timers.size, 0)
})

test('WC10: successful AR pipeline updates tracking/features and flushes only when normal', async t => {
  const {s, time, pipeline, runOptions, camera, scene, messages} = fixture(t); s.arReady = true
  await s.startAR()
  assert.equal(runOptions().canvas, s.canvas)
  for (const status of ['requesting', 'hasStream', 'hasVideo']) pipeline().onCameraStatusChange({status})
  assert.match(messages.at(-1), /Detecting/)
  s.peerOnline = true; s.approved = false; pipeline().onStart()
  assert.equal(s.running, true); assert.equal(s.scene, scene); assert.equal(s.camera, camera)
  assert.equal(s.startPeer.mock.callCount(), 1); assert.equal(time.timers.size, 0)
  assert.match(messages.at(-1), /Allow sharing/)
  pipeline().onCameraStatusChange({status: 'failed'}); assert.equal(s.arAttemptFailed, false)
  pipeline().onUpdate({}); assert.equal(s.tracking, 'INITIALIZING')
  pipeline().onUpdate({processCpuResult: {reality: {trackingStatus: 'NORMAL', worldPoints: [{id: 0, position: {x: 0, y: 0, z: -1}}, null]}}})
  assert.equal(s.worldPoints.size, 1); assert.equal(s.lastWorldPointsAt, time.now())
  s.pendingAnnotations = [{}]; pipeline().onRender()
  assert.deepEqual(s.flushPendingAnnotations.mock.calls[0].arguments, [true])
  s.tracking = 'LIMITED'; pipeline().onRender()
  assert.equal(s.flushPendingAnnotations.mock.callCount(), 1)
  assert.equal(s.captureFreeze.mock.callCount(), 2)
})

test('WC11: composited capture honors dimensions, 15fps throttle and pending freeze bypass', t => {
  const {s, time} = fixture(t)
  let captures = 0
  s.sharedCanvas.captureStream = fps => { assert.equal(fps, 15); captures++; return {} }
  for (const [width, height] of [[159, 120], [160, 119]]) {
    Object.assign(s.canvas, {width, height}); s.updateSharedFrame()
    assert.equal(s.sharedContext.draws.length, 0)
  }
  Object.assign(s.canvas, {width: 160, height: 120}); s.updateSharedFrame()
  assert.equal(s.sharedCanvas.width, 160); assert.equal(s.sharedCanvas.height, 120)
  s.updateSharedFrame(); assert.equal(s.sharedContext.draws.length, 1)
  time.advance(66); s.updateSharedFrame(); assert.equal(s.sharedContext.draws.length, 1)
  time.advance(1); s.updateSharedFrame(); assert.equal(s.sharedContext.draws.length, 2)
  s.pendingFreeze = {}; Object.assign(s.canvas, {width: 1920, height: 1080}); s.updateSharedFrame()
  assert.equal(s.sharedCanvas.width, 960); assert.equal(s.sharedCanvas.height, 540)
  assert.equal(captures, 1); assert.equal(s.shareStream.mock.callCount(), 1)
  assert.deepEqual(s.sharedContext.draws.at(-1), [s.canvas, 0, 0, 960, 540])
})

test('WC12: unavailable captureStream falls back and retries on a later frame', t => {
  const {s, time} = fixture(t)
  s.sharedCanvas.captureStream = () => { throw new Error('unsupported') }
  assert.doesNotThrow(s.updateSharedFrame); assert.equal(s.stream, undefined)
  time.advance(67); s.sharedCanvas.captureStream = () => ({id: 'stream'}); s.updateSharedFrame()
  assert.deepEqual(s.stream, {id: 'stream'}); assert.equal(s.shareStream.mock.callCount(), 1)
})

test('WC13: simulation moves in canvas coordinates and stops scheduling after media shutdown', async t => {
  const {s, frames} = fixture(t)
  await s.startSim()
  assert.equal(s.running, true); assert.equal(s.tracking, 'NORMAL'); assert.equal(s.canvas.width, 800)
  const events = s.canvas.events
  events.pointermove({clientX: 100, clientY: 100}); assert.equal(s.sim.x, 0)
  events.pointerdown({clientX: 10, clientY: 20, pointerId: 1})
  events.pointermove({clientX: 30, clientY: 60})
  assert.equal(s.sim.x, -50); assert.equal(s.sim.y, -100); assert.equal(s.canvas.captured, 1)
  events.pointerup(); events.pointermove({clientX: 0, clientY: 0}); assert.equal(s.sim.x, -50)
  s.markers = [{type: 'stroke', points: [{x: 1, y: 2}, {x: 3, y: 4}]}, {type: 'arrow', number: 1, x: 10, y: 20, droppedAt: 1}]
  s.simScene.complete = true; s.simScene.naturalWidth = 1200
  s.drawSim(); assert.equal(frames.length, 2)
  s.mode = null; frames.at(-1)(); assert.equal(frames.length, 2)
})

test('WC14: relay frames require running, approval, targets and nonzero dimensions', t => {
  const {s, time, sent} = fixture(t)
  s.bindPhoneCamera()
  // Run only the relay interval; glass-tone has its own DOM sampling tests.
  const relay = [...time.timers.values()].at(-1).fn
  relay(); assert.deepEqual(sent, [])
  s.running = true; relay(); assert.deepEqual(sent, [])
  s.approved = true; s.relayTargets = () => []; relay(); assert.deepEqual(sent, [])
  s.relayTargets = () => ['A', 'B']; s.sharedCanvas.width = 0; relay(); assert.deepEqual(sent, [])
  s.sharedCanvas.width = 1920; s.sharedCanvas.height = 1080; relay()
  assert.equal(s.relayCanvas.width, 720); assert.equal(s.relayCanvas.height, 405)
  assert.deepEqual(sent, [{type: 'fallback-frame', targets: ['A', 'B'], image: 'data:image/jpeg;base64,YQ=='}])
  s.relayCanvas.toDataURL = () => { throw new Error('tainted canvas') }
  assert.doesNotThrow(relay); assert.equal(sent.length, 1)
})
