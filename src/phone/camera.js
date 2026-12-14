import {MSG} from '../protocol.js'
import {indexWorldPoints} from '../feature-anchor.js'
import {DROP_MS, dropHeight} from '../drop.js'
import {createGlassToneSampler, coverRect} from '../glass-tone.js'
import {encodeJpeg} from './jpeg.js'

const CAPTURE_FPS = 15
const FRAME_MS = 1000 / CAPTURE_FPS
const FROZEN_FRAME_MS = 200

export function createPhoneCamera(shared) {
  shared.canvas = shared.$('camera')
  shared.mode = undefined
  shared.running = false
  shared.scene = undefined
  shared.camera = undefined
  shared.tracking = 'Camera off'
  shared.arReady = false
  shared.arPreparationFailed = false
  shared.arCompatible = true
  shared.arStartupTimer = null
  shared.arAttemptFailed = false
  // Keep only the latest SDK frame. Most frames have no anchor to look up.
  let latestPoints, indexedPoints
  Object.defineProperty(shared, 'worldPoints', {
    get() {
      if (!indexedPoints) {
        indexedPoints = indexWorldPoints(latestPoints)
        latestPoints = null
      }
      return indexedPoints
    },
  })
  shared.lastWorldPointsAt = 0
  shared.sim = {x: 0, y: 0, drag: null, ctx: null, dirty: true}
  shared.simScene = new Image()
  shared.simScene.onload = () => { shared.sim.dirty = true }
  shared.sharedCanvas = document.createElement('canvas')
  shared.sharedContext = shared.sharedCanvas.getContext('2d', {alpha: false})
  let nextFrameAt = FRAME_MS, lastInterval = FRAME_MS
  let resumeFrames = 0
  let captureFailures = 0, retryCaptureAt = 0
  shared.relayCanvas = document.createElement('canvas')
  shared.relayContext = shared.relayCanvas.getContext('2d')
  let sampleDue = false, relayDue = false, encoding = false, captureEpoch = 0

  function supportsSpatialAR() {
    const xr = window.XR8
    if (!xr?.XrDevice?.isDeviceBrowserCompatible || !xr?.XrConfig?.device) return true
    try {
      return xr.XrDevice.isDeviceBrowserCompatible({allowedDevices: xr.XrConfig.device().MOBILE_AND_HEADSETS})
    } catch { return true }
  }

  function failARStart(message) {
    if (shared.running || shared.arAttemptFailed) return
    shared.arAttemptFailed = true
    clearTimeout(shared.arStartupTimer)
    shared.arStartupTimer = null
    try { window.XR8?.stop?.() } catch {}
    shared.$('startup').classList.remove('hidden')
    shared.$('start-ar').disabled = false
    shared.$('start-ar').textContent = 'Refresh and retry'
    shared.$('start-ar').onclick = () => location.reload()
    shared.$('retry-camera').classList.remove('hidden')
    shared.$('approve-join').disabled = true
    shared.pill('Camera didn’t open')
    shared.status(message)
  }

  function stopCapture() {
    captureEpoch++
    shared.stream?.getTracks().forEach(track => track.stop())
    shared.stream = null
    nextFrameAt = 0
    resumeFrames = 0
    captureFailures = retryCaptureAt = 0
    relayDue = false
  }

  // Stopping WebRTC completely slows the first new frame after release.
  // Keep a warm track under the still, and never slow a second live viewer.
  function captureInterval() {
    if (!shared.stream || !shared.connections) return FRAME_MS
    let interval = Infinity
    for (const viewer of shared.connections.values()) {
      const state = viewer.peer?.pc.connectionState
      if (!state || state === 'failed' || state === 'disconnected' || state === 'closed') continue
      if (state !== 'connected' || !shared.frozen || viewer.id !== shared.frozen.owner) return FRAME_MS
      interval = FROZEN_FRAME_MS
    }
    return interval
  }

  function refreshLiveView() {
    // A fast release may follow the arrow frame by only a few milliseconds.
    // Count that frame towards the live cadence rather than copying it twice.
    const copiedAt = shared.frozen?.liveFrameAt
    const primed = copiedAt != null && lastInterval === FROZEN_FRAME_MS
    nextFrameAt = primed ? copiedAt + FRAME_MS : 0
    resumeFrames = primed ? 1 : 2
    relayDue = true
  }

  function updateSharedFrame() {
    // A WebGL drawing buffer may be cleared as soon as onRender returns.
    // Sample the local preview here without starting a capture track.
    if (sampleDue) { sampleDue = false; sampleTone() }
    if (!shared.approved || document.hidden) return
    const now = performance.now()
    const canCapture = !shared.forceRelay && now >= retryCaptureAt && typeof shared.sharedCanvas.captureStream === 'function'
    let targets
    if (relayDue && !encoding) {
      relayDue = false
      if (canRelay()) targets = shared.relayTargets()
    }
    const freezeDue = shared.pendingFreeze && !shared.pendingFreeze.encoding
    const interval = canCapture ? captureInterval() : Infinity
    const arrowDue = interval === FROZEN_FRAME_MS && shared.frozen.liveFrameDue && !shared.pendingFreeze
    if (interval !== FRAME_MS || shared.pendingFreeze) resumeFrames = 0
    const wake = (interval < lastInterval && !resumeFrames) || arrowDue
    if (wake) nextFrameAt = 0
    lastInterval = interval
    if (interval === Infinity) {
      // No active video sender. Scale directly from this render to JPEG,
      // skipping both the large WebRTC canvas and a second resampling pass.
      if (targets?.length) sendPreview(targets, shared.canvas)
      return
    }
    if (now >= nextFrameAt || freezeDue || (targets?.length && interval > FRAME_MS)) {
      if (!copySharedFrame()) return
      if (arrowDue || (interval === FROZEN_FRAME_MS && shared.frozen.liveFrameAt != null)) {
        shared.frozen.liveFrameDue = false
        shared.frozen.liveFrameAt = now
      }
      if (wake || resumeFrames) {
        // If the first paint misses capture, request the next regular paint
        // too. No extra draws, timers or change to the steady-state rate.
        try { shared.stream?.getVideoTracks?.()[0]?.requestFrame?.() } catch {}
        if (resumeFrames) resumeFrames--
      }
      // Preserve the cadence across small scheduling delays. After a pause
      // start a fresh period, never replay the missed frames in a burst.
      const late = now - nextFrameAt
      nextFrameAt = !freezeDue && late >= 0 && late < interval / 2
        ? nextFrameAt + interval : now + interval
    }
    if (targets?.length) sendPreview(targets, shared.sharedCanvas)
  }

  function copySharedFrame() {
    const width = shared.canvas.width || shared.canvas.clientWidth
    const height = shared.canvas.height || shared.canvas.clientHeight
    if (width < 160 || height < 120) return
    const scale = Math.min(1, 960 / Math.max(width, height))
    const outWidth = Math.max(1, Math.round(width * scale))
    const outHeight = Math.max(1, Math.round(height * scale))
    if (shared.sharedCanvas.width !== outWidth || shared.sharedCanvas.height !== outHeight) {
      shared.sharedCanvas.width = outWidth
      shared.sharedCanvas.height = outHeight
    }
    shared.sharedContext.drawImage(shared.canvas, 0, 0, outWidth, outHeight)
    if (!shared.stream) {
      try {
        shared.stream = shared.sharedCanvas.captureStream(CAPTURE_FPS)
      } catch (error) {
        // Some browsers expose captureStream but reject every attempt. Retry
        // the next frame once, then keep the JPEG path running between probes.
        if (++captureFailures === 1) console.warn('Composited WebRTC capture unavailable; using relay', error)
        else retryCaptureAt = performance.now() + 1000 * 2 ** Math.min(3, captureFailures - 2)
        return true
      }
      captureFailures = retryCaptureAt = 0
      try { shared.shareStream() } catch (error) { console.warn('Could not share captured track', error) }
    }
    return true
  }

  function loadScript(url, preloadSlam = false) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = url; script.crossOrigin = 'anonymous'
      if (preloadSlam) script.dataset.preloadChunks = 'slam'
      const timer = setTimeout(() => {
        script.remove()
        reject(new Error('Camera components took too long to load'))
      }, 30000)
      script.onload = () => { clearTimeout(timer); resolve() }
      script.onerror = () => { clearTimeout(timer); reject(new Error(`Couldn’t load ${url}`)) }
      document.head.append(script)
    })
  }

  async function prepareAR() {
    shared.$('start-ar').disabled = true
    shared.$('start-ar').textContent = 'Preparing camera…'
    try {
      // Upgrade these pinned SDK versions together, then regress on real phones.
      const extras = 'https://cdn.jsdelivr.net/npm/@8thwall/xrextras@1.0.0/dist/xrextras.js'
      const landing = 'https://cdn.jsdelivr.net/npm/@8thwall/landing-page@1.0.0/dist/landing-page.js'
      const engine = 'https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1.0.0/dist/xr.js'
      // Fetch in parallel but keep the SDK's execution order and error handling.
      for (const href of [landing, engine]) {
        const link = document.createElement('link')
        link.rel = 'preload'; link.as = 'script'; link.crossOrigin = 'anonymous'; link.href = href
        document.head.append(link)
      }
      await shared.loadScript(extras)
      await shared.loadScript(landing)
      const loaded = new Promise(resolve => window.addEventListener('xrloaded', resolve, {once: true}))
      await shared.loadScript(engine, true)
      if (!window.XR8) {
        await Promise.race([loaded, new Promise((_, reject) => setTimeout(() => reject(new Error('Camera components took too long to load')), 30000))])
      }
      shared.arCompatible = shared.supportsSpatialAR()
      if (!shared.arCompatible) {
        shared.$('start-ar').disabled = true
        shared.$('start-ar').textContent = 'Use a phone for the camera'
        shared.updateApprovalButton()
        // Desktop simulation is already running; keep its status instead of telling the tester to use a phone
        if (shared.mode !== 'simulate') shared.status('This device or browser can’t open the AR camera. Use Safari on iPhone or Chrome on Android')
        return
      }
      shared.arReady = true
      if (!shared.terminalMessage) {
        shared.$('start-ar').disabled = false
        shared.$('start-ar').textContent = 'Open camera'
      }
      if (!shared.terminalMessage) shared.updateApprovalButton()
    } catch (error) {
      if (shared.running || shared.terminalMessage) return
      shared.arPreparationFailed = true
      shared.$('retry-camera').classList.remove('hidden')
      shared.$('start-ar').textContent = 'Refresh and retry'
      shared.$('start-ar').disabled = false
      shared.$('start-ar').onclick = () => location.reload()
      shared.updateApprovalButton()
      console.error(error); shared.status('Camera components didn’t load. Check your connection and refresh')
    }
  }

  async function startAR() {
    if (shared.running || shared.terminalMessage) return
    if (!shared.arCompatible) return shared.status('This device can’t open the AR camera. Open this page on a phone')
    if (!shared.arReady) return shared.status('The camera is still getting ready. Please wait')
    if (!isSecureContext) return shared.status('The camera needs a link that starts with https')
    shared.$('start-ar').disabled = true
    shared.status('Opening camera…')
    await shared.acquireMicrophone()
    if (shared.terminalMessage) return
    try {
      shared.arAttemptFailed = false
      shared.arStartupTimer = setTimeout(() => shared.failARStart('The camera is taking too long. Allow camera access, close other apps using the camera, then refresh'), 25000)
      shared.mode = 'ar'
      shared.$('mode-badge').textContent = ''
      window.XR8.XrController.configure({scale: 'absolute', enableWorldPoints: true})
      window.XR8.addCameraPipelineModules([
        window.XR8.GlTextureRenderer.pipelineModule(),
        window.XR8.Threejs.pipelineModule(),
        window.XR8.XrController.pipelineModule(),
        window.XRExtras.FullWindowCanvas.pipelineModule(),
        window.XRExtras.Loading.pipelineModule(),
        window.XRExtras.RuntimeError.pipelineModule(),
        // On return from another app or the lock screen the engine alone only replays its video; this
        // module resumes the session, which reopens the camera if the system has closed it meanwhile.
        window.XRExtras.PauseOnHidden.pipelineModule(),
        {
          name: 'remote-guidance',
          onStart: () => {
            if (shared.arAttemptFailed || shared.terminalMessage) return
            const xrScene = window.XR8.Threejs.xrScene()
            shared.scene = xrScene.scene; shared.camera = xrScene.camera
            shared.camera.position.set(0, 0, 0)
            window.XR8.XrController.updateCameraProjectionMatrix({origin: shared.camera.position, facing: shared.camera.quaternion})
            shared.running = true; shared.$('camera-off').classList.add('hidden')
            shared.tracking = 'INITIALIZING'
            shared.pill('Detecting surroundings · Move slowly')
            shared.updateCameraLabel?.()
            clearTimeout(shared.arStartupTimer)
            shared.arStartupTimer = null
            shared.startPeer()
            shared.$('startup').classList.add('hidden')
            shared.$('clear-phone').disabled = false
            shared.$('end-phone').disabled = false
            shared.status(shared.peerOnline && !shared.approved ? 'Camera on. Tap “Allow sharing” to let them see it' : 'Camera on. Point at the item and move the phone slowly')
          },
          onCameraStatusChange: ({status: cameraStatus}) => {
            if (shared.arAttemptFailed || shared.running) return
            if (cameraStatus === 'failed') shared.failARStart('The camera didn’t open. Allow camera access, close other apps using the camera, then refresh')
            else if (cameraStatus === 'requesting') shared.status('Allow camera access in the prompt…')
            else if (cameraStatus === 'hasStream') shared.status('Camera allowed, opening…')
            else if (cameraStatus === 'hasVideo') shared.status('Camera on. Detecting surroundings…')
          },
          onException: error => { console.error(error); shared.failARStart('The camera didn’t start. Please refresh') },
          onUpdate: ({processCpuResult}) => {
            const reality = processCpuResult?.reality
            const next = reality?.trackingStatus
            if (next) {
              shared.tracking = next
            }
            if (Array.isArray(reality?.worldPoints)) {
              latestPoints = reality.worldPoints
              indexedPoints = null
              shared.lastWorldPointsAt = performance.now()
            }
            shared.updateSpatialMarkers()
          },
          onRender: () => {
            shared.animateDrops()
            shared.updateSharedFrame()
            shared.captureFreeze()
            if (shared.tracking === 'NORMAL' && shared.pendingAnnotations.length) shared.flushPendingAnnotations(true)
          },
        },
      ])
      const result = window.XR8.run({canvas: shared.canvas})
      result?.catch?.(error => { console.error(error); shared.failARStart('The camera didn’t start. Please refresh') })
    } catch (error) {
      console.error(error); shared.failARStart('The camera didn’t start. Please refresh')
    }
  }

  function drawSim() {
    if (shared.mode !== 'simulate') return
    if (shared.sim.dirty) paintSim()
    shared.updateSharedFrame()
    shared.captureFreeze()
    requestAnimationFrame(shared.drawSim)
  }

  function paintSim() {
    shared.sim.dirty = false
    const now = performance.now()
    const ctx = shared.sim.ctx, w = shared.canvas.width, h = shared.canvas.height
    ctx.fillStyle = '#f5f5f7'; ctx.fillRect(0, 0, w, h)
    ctx.save(); ctx.translate(-shared.sim.x, -shared.sim.y)
    // The photo is 1200 x 900; crop a portrait slice around the bracket so nothing is stretched
    if (shared.simScene.complete && shared.simScene.naturalWidth) ctx.drawImage(shared.simScene, 390, 0, 660, 900, -40, 0, 880, 1200)
    shared.markers.forEach(mark => {
      ctx.strokeStyle = shared.markCss; ctx.lineWidth = 7
      if (mark.type === 'stroke') {
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'
        ctx.beginPath()
        mark.points.forEach((point, i) => i ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y))
        ctx.stroke()
        return
      }
      // Flat version of makeArrow(): shaft, downward cone, white contact dot at the tip, number plate above
      ctx.save()
      if (mark.droppedAt && now - mark.droppedAt < DROP_MS) {
        ctx.translate(0, -dropHeight(now - mark.droppedAt) * 70)
        shared.sim.dirty = true
      }
      ctx.fillStyle = shared.markCss
      ctx.fillRect(mark.x - 5.8, mark.y - 90, 11.6, 62)
      ctx.beginPath(); ctx.moveTo(mark.x - 21.6, mark.y - 31); ctx.lineTo(mark.x + 21.6, mark.y - 31); ctx.lineTo(mark.x, mark.y + 5); ctx.fill()
      ctx.beginPath(); ctx.arc(mark.x, mark.y - 120, 25, 0, 2 * Math.PI); ctx.fill()
      ctx.fillStyle = 'white'
      ctx.beginPath(); ctx.arc(mark.x, mark.y, 8, 0, 2 * Math.PI); ctx.fill()
      ctx.font = 'bold 32px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(mark.number), mark.x, mark.y - 118)
      ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic'
      ctx.restore()
    })
    ctx.restore()
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)'; ctx.fillRect(12, 14, 444, 44)
    ctx.fillStyle = '#1d1d1f'; ctx.font = 'bold 24px Arial'; ctx.fillText('Desktop simulation · Drag to move', 22, 45)
  }

  async function startSim() {
    await shared.acquireMicrophone()
    if (shared.terminalMessage) return
    shared.mode = 'simulate'; shared.running = true; shared.$('camera-off').classList.add('hidden'); shared.tracking = 'NORMAL'
    shared.updateCameraLabel?.()
    shared.$('mode-badge').textContent = '· Desktop simulation'
    shared.$('startup').classList.add('hidden')
    shared.$('clear-phone').disabled = false; shared.$('end-phone').disabled = false
    shared.canvas.width = 800; shared.canvas.height = 1200
    shared.sim.dirty = true
    shared.sim.ctx = shared.canvas.getContext('2d')
    shared.canvas.addEventListener('pointerdown', event => { shared.sim.drag = {x: event.clientX, y: event.clientY}; shared.canvas.setPointerCapture(event.pointerId) })
    shared.canvas.addEventListener('pointermove', event => {
      if (!shared.sim.drag) return
      const scale = shared.canvas.width / shared.canvas.clientWidth
      shared.sim.x -= (event.clientX - shared.sim.drag.x) * scale
      shared.sim.y -= (event.clientY - shared.sim.drag.y) * scale
      shared.sim.dirty = true
      shared.sim.drag = {x: event.clientX, y: event.clientY}
    })
    shared.canvas.addEventListener('pointerup', () => { shared.sim.drag = null })
    shared.pill('Simulation running', true); shared.status(shared.roomCreator === 'expert' ? 'Simulation started. Choose whether to share' : 'Simulation started. Send the link to whoever will help')
    shared.startPeer()
    shared.drawSim()
  }

  const sampleTone = createGlassToneSampler((context, width, height) => {
    if (!shared.running || !shared.canvas.width || !shared.canvas.height) return
    const source = shared.stream && lastInterval !== Infinity ? shared.sharedCanvas : shared.canvas
    const box = shared.canvas.getBoundingClientRect()
    const shown = coverRect(source.width, source.height, box.width, box.height)
    const kx = width / innerWidth, ky = height / innerHeight
    context.drawImage(source, (box.left + shown.x) * kx, (box.top + shown.y) * ky, shown.w * kx, shown.h * ky)
  }, () => document.querySelectorAll('.phone-shell .glass, .connection-notice'),
  () => shared.running ? null : 'off')

  function canRelay() {
    return shared.running && shared.approved && !document.hidden && shared.room?.canSendPreview() !== false
  }

  function sendPreview(targets, source) {
    if (source === shared.canvas && (source.width < 160 || source.height < 120)) return
    const canvas = shared.relayCanvas
    const scale = Math.min(1, 720 / Math.max(source.width, source.height))
    const width = Math.round(source.width * scale), height = Math.round(source.height * scale)
    if (!width || !height) return
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    const epoch = captureEpoch
    try {
      shared.relayContext.drawImage(source, 0, 0, width, height)
    } catch (error) { console.warn('Relay preview unavailable', error); return }
    // Only one lossy preview may be outstanding. Never send it to a new
    // audience, or after a transport recovered while the JPEG was encoded.
    encoding = true
    encodeJpeg(canvas, 0.48, image => {
      encoding = false
      if (!image || epoch !== captureEpoch || !canRelay()) return
      const remaining = shared.relayTargets().filter(id => targets.includes(id))
      if (remaining.length) shared.send({type: MSG.FALLBACK_FRAME, targets: remaining, image})
    })
  }

  function bindPhoneCamera() {
    setInterval(() => {
      if (document.hidden) return
      if (!shared.running || (shared.stream && lastInterval !== Infinity)) sampleTone()
      else sampleDue = true
      relayDue = shared.running && shared.approved
    }, 500)
  }

  return {supportsSpatialAR, failARStart, updateSharedFrame, stopCapture, refreshLiveView, loadScript, prepareAR, startAR, drawSim, startSim, bindPhoneCamera}
}
