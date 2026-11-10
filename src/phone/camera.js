import {MSG} from '../protocol.js'
import {indexWorldPoints} from '../feature-anchor.js'
import {dropHeight} from '../drop.js'
import {watchGlassTone, coverRect} from '../glass-tone.js'

export function createPhoneCamera(shared) {
  shared.canvas = shared.$('camera')
  shared.mode = undefined
  shared.running = false
  shared.scene = undefined
  shared.camera = undefined
  shared.tracking = '相机未开启'
  shared.arReady = false
  shared.arCompatible = true
  shared.arStartupTimer = null
  shared.arAttemptFailed = false
  shared.worldPoints = new Map()
  shared.lastWorldPointsAt = 0
  shared.sim = {x: 0, y: 0, drag: null, ctx: null}
  shared.simScene = new Image()
  shared.sharedCanvas = document.createElement('canvas')
  shared.sharedContext = shared.sharedCanvas.getContext('2d', {alpha: false})
  shared.lastSharedFrame = 0
  shared.relayCanvas = document.createElement('canvas')
  shared.relayContext = shared.relayCanvas.getContext('2d')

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
    shared.$('start-ar').textContent = '刷新后重试'
    shared.$('start-ar').onclick = () => location.reload()
    shared.$('approve-join').disabled = true
    shared.pill('相机没能打开')
    shared.status(message)
  }

  function updateSharedFrame() {
    const now = performance.now()
    if (now - shared.lastSharedFrame < 1000 / 15 && !shared.pendingFreeze) return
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
    shared.lastSharedFrame = now
    if (!shared.stream && typeof shared.sharedCanvas.captureStream === 'function') {
      try {
        shared.stream = shared.sharedCanvas.captureStream(15)
        shared.shareStream()
      } catch (error) { console.warn('Composited WebRTC capture unavailable; using relay', error) }
    }
  }

  function loadScript(url, preloadSlam = false) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = url; script.crossOrigin = 'anonymous'
      if (preloadSlam) script.dataset.preloadChunks = 'slam'
      script.onload = resolve; script.onerror = () => reject(new Error(`无法加载 ${url}`))
      document.head.append(script)
    })
  }

  async function prepareAR() {
    shared.$('start-ar').disabled = true
    shared.$('start-ar').textContent = '正在准备相机…'
    try {
      // Upgrade these pinned SDK versions together, then regress on real phones.
      await shared.loadScript('https://cdn.jsdelivr.net/npm/@8thwall/xrextras@1.0.0/dist/xrextras.js')
      await shared.loadScript('https://cdn.jsdelivr.net/npm/@8thwall/landing-page@1.0.0/dist/landing-page.js')
      const loaded = new Promise(resolve => window.addEventListener('xrloaded', resolve, {once: true}))
      await shared.loadScript('https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1.0.0/dist/xr.js', true)
      if (!window.XR8) {
        await Promise.race([loaded, new Promise((_, reject) => setTimeout(() => reject(new Error('相机组件加载超时')), 30000))])
      }
      shared.arCompatible = shared.supportsSpatialAR()
      if (!shared.arCompatible) {
        shared.$('start-ar').disabled = true
        shared.$('start-ar').textContent = '请用手机打开相机'
        shared.updateApprovalButton()
        // Desktop simulation is already running; keep its status instead of telling the tester to use a phone
        if (shared.mode !== 'simulate') shared.status('这台设备或浏览器打不开空间相机。请用 iPhone 的 Safari 或安卓手机的 Chrome 打开')
        return
      }
      shared.arReady = true
      if (!shared.terminalMessage) {
        shared.$('start-ar').disabled = false
        shared.$('start-ar').textContent = '打开相机'
      }
      if (!shared.terminalMessage) shared.updateApprovalButton()
    } catch (error) {
      shared.$('start-ar').textContent = '相机暂时不可用'
      if (shared.peerOnline) shared.$('approve-join').textContent = '相机不可用'
      if (!shared.running && !shared.terminalMessage) { console.error(error); shared.status('相机组件没能加载，请检查网络后刷新页面') }
    }
  }

  async function startAR() {
    if (shared.running || shared.terminalMessage) return
    if (!shared.arCompatible) return shared.status('这台设备打不开空间相机，请用手机打开这个页面')
    if (!shared.arReady) return shared.status('相机还在准备，请稍等')
    if (!isSecureContext) return shared.status('这个地址不能打开相机，请用 https 开头的链接')
    shared.$('start-ar').disabled = true
    shared.status('正在打开相机…')
    await shared.acquireMicrophone()
    if (shared.terminalMessage) return
    try {
      shared.arAttemptFailed = false
      shared.arStartupTimer = setTimeout(() => shared.failARStart('相机打开太久没反应。请允许浏览器使用相机，关掉其他正在用相机的应用，再刷新重试'), 25000)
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
            clearTimeout(shared.arStartupTimer)
            shared.arStartupTimer = null
            shared.startPeer()
            shared.$('startup').classList.add('hidden')
            shared.$('clear-phone').disabled = false
            shared.$('end-phone').disabled = false
            shared.status(shared.peerOnline && !shared.approved ? '相机已打开，点“允许共享”后对方就能看到画面' : '相机已打开，请对着要处理的地方慢慢移动手机')
          },
          onCameraStatusChange: ({status: cameraStatus}) => {
            if (shared.arAttemptFailed || shared.running) return
            if (cameraStatus === 'failed') shared.failARStart('相机没能打开。请允许浏览器使用相机，关掉其他正在用相机的应用后刷新')
            else if (cameraStatus === 'requesting') shared.status('请在弹出的提示里允许使用相机…')
            else if (cameraStatus === 'hasStream') shared.status('已允许使用相机，正在打开…')
            else if (cameraStatus === 'hasVideo') shared.status('相机已打开，正在识别周围环境…')
          },
          onException: error => { console.error(error); shared.failARStart('相机没能启动，请刷新页面重试') },
          onUpdate: ({processCpuResult}) => {
            const reality = processCpuResult?.reality
            const next = reality?.trackingStatus
            if (next) {
              shared.tracking = next
            }
            if (Array.isArray(reality?.worldPoints)) {
              shared.worldPoints = indexWorldPoints(reality.worldPoints)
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
      result?.catch?.(error => { console.error(error); shared.failARStart('相机没能启动，请刷新页面重试') })
    } catch (error) {
      console.error(error); shared.failARStart('相机没能启动，请刷新页面重试')
    }
  }

  function drawSim() {
    if (shared.mode !== 'simulate') return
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
      if (mark.droppedAt) ctx.translate(0, -dropHeight(performance.now() - mark.droppedAt) * 70)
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
    ctx.fillStyle = '#1d1d1f'; ctx.font = 'bold 24px Arial'; ctx.fillText('桌面模拟 · 拖动画面模拟手机移动', 22, 45)
    shared.updateSharedFrame()
    shared.captureFreeze()
    requestAnimationFrame(shared.drawSim)
  }

  async function startSim() {
    await shared.acquireMicrophone()
    if (shared.terminalMessage) return
    shared.mode = 'simulate'; shared.running = true; shared.$('camera-off').classList.add('hidden'); shared.tracking = 'NORMAL'
    shared.$('mode-badge').textContent = '· 桌面模拟'
    shared.$('startup').classList.add('hidden')
    shared.$('clear-phone').disabled = false; shared.$('end-phone').disabled = false
    shared.canvas.width = 800; shared.canvas.height = 1200
    shared.sim.ctx = shared.canvas.getContext('2d')
    shared.canvas.addEventListener('pointerdown', event => { shared.sim.drag = {x: event.clientX, y: event.clientY}; shared.canvas.setPointerCapture(event.pointerId) })
    shared.canvas.addEventListener('pointermove', event => {
      if (!shared.sim.drag) return
      const scale = shared.canvas.width / shared.canvas.clientWidth
      shared.sim.x -= (event.clientX - shared.sim.drag.x) * scale
      shared.sim.y -= (event.clientY - shared.sim.drag.y) * scale
      shared.sim.drag = {x: event.clientX, y: event.clientY}
    })
    shared.canvas.addEventListener('pointerup', () => { shared.sim.drag = null })
    shared.pill('模拟运行中', true); shared.status(shared.roomCreator === 'expert' ? '桌面模拟已开始，请确认是否共享画面' : '桌面模拟已开始，把链接发给要帮你看画面的人')
    shared.startPeer()
    shared.drawSim()
  }

  function bindPhoneCamera() {
    watchGlassTone((context, width, height) => {
      if (!shared.running || !shared.sharedCanvas.width) return
      const box = shared.canvas.getBoundingClientRect()
      const shown = coverRect(shared.sharedCanvas.width, shared.sharedCanvas.height, box.width, box.height)
      const kx = width / innerWidth, ky = height / innerHeight
      context.drawImage(shared.sharedCanvas, (box.left + shown.x) * kx, (box.top + shown.y) * ky, shown.w * kx, shown.h * ky)
    }, () => document.querySelectorAll('.phone-shell .glass, .connection-notice'))
    setInterval(() => {
      if (!shared.running || !shared.approved) return
      const targets = shared.relayTargets()
      if (!targets.length) return
      const source = shared.sharedCanvas
      const width = source.width
      const height = source.height
      if (!source || !width || !height) return
      const scale = Math.min(1, 720 / Math.max(width, height))
      shared.relayCanvas.width = Math.round(width * scale)
      shared.relayCanvas.height = Math.round(height * scale)
      try {
        shared.relayContext.drawImage(source, 0, 0, shared.relayCanvas.width, shared.relayCanvas.height)
        shared.send({type: MSG.FALLBACK_FRAME, targets, image: shared.relayCanvas.toDataURL('image/jpeg', 0.48)})
      } catch (error) { console.warn('Relay preview unavailable', error) }
    }, 500)
  }

  return {supportsSpatialAR, failARStart, updateSharedFrame, loadScript, prepareAR, startAR, drawSim, startSim, bindPhoneCamera}
}
