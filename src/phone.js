import * as THREE from 'three'
import {connectRoom, createPeer} from './room.js'
import {indexWorldPoints, createFeatureAnchor, estimateAnchorOffset} from './feature-anchor.js'
import {sampleFrame, alignFrames, shiftPoint} from './frame-alignment.js'
import {projectStrokeOnPlane} from './spatial-stroke.js'
import {invitationLink} from './share-link.js'

window.THREE = THREE
const $ = id => document.getElementById(id)
const canvas = $('camera')
const params = new URLSearchParams(location.search)
const forceRelay = params.get('relay') === '1'
const simulationEnabled = params.get('simulate') === '1'
const requestedCode = params.get('room')
const resumeCode = requestedCode === null ? null
  : /^[A-Z2-9]{6}$/.test(requestedCode.toUpperCase()) ? requestedCode.toUpperCase() : 'INVALID'
const resumeToken = resumeCode && sessionStorage.getItem(`pointhere-room-${resumeCode}`)
let code = ''
let roomCreator = 'phone'

let room, peer, peerOnline = false, approved = false, helperReady = false, iceServers, stream, micStream, mode, running = false
let terminalMessage = null
let voiceOnlyTimer
let scene, camera, tracking = '待启动', frozen, pendingFreeze
const FREEZE_WAIT_MS = 4000
const FREEZE_MOVE_METERS = 0.12
const FREEZE_TURN_DEGREES = 8
const TRACKING_GRACE_MS = 1500
const ANNOTATION_RECOVERY_MS = 1800
const UNTEXTURED_MOVE_METERS = 0.035
const UNTEXTURED_TURN_DEGREES = 2.5
const MAX_ANCHOR_JUMP_METERS = 0.12
let arReady = false
let arCompatible = true, arStartupTimer = null, arAttemptFailed = false
let micPromise = null
const markers = []
const actions = []
let worldPoints = new Map(), lastWorldPointsAt = 0
let lastNormalTrackingAt = 0
let pendingAnnotations = [], annotationRecoveryTimer = null
const sim = {x: 0, y: 0, drag: null, ctx: null}
const sharedCanvas = document.createElement('canvas')
const sharedContext = sharedCanvas.getContext('2d', {alpha: false})
let lastSharedFrame = 0

function status(message) { $('phone-status').textContent = message }
function pill(message, active = false) {
  $('tracking-pill').textContent = message
  $('tracking-pill').classList.toggle('good', active)
}
function send(message) { room?.send(message) }

async function acquireMicrophone() {
  if (micStream) return
  if (micPromise) return micPromise
  $('audio-status').textContent = '正在请求麦克风权限…'
  micPromise = (async () => {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})
      $('mute-phone').disabled = false
      $('retry-mic-phone').classList.add('hidden')
      $('audio-status').textContent = '麦克风已开启'
      if (peer) {
        peer.addStream(micStream)
        peer.offer().catch(error => status(`语音补连失败：${error.message}`))
      }
    } catch {
      $('retry-mic-phone').classList.remove('hidden')
      $('audio-status').textContent = '麦克风未开启，请检查权限后点“开启麦克风”'
    } finally { micPromise = null }
  })()
  return micPromise
}

function updateApprovalButton() {
  const button = $('approve-join')
  if (running || simulationEnabled) {
    button.disabled = false
    button.textContent = '允许共享'
  } else if (!arCompatible) {
    button.disabled = true
    button.textContent = '当前设备不支持空间 AR'
  } else if (arReady) {
    button.disabled = false
    button.textContent = '允许共享并打开相机'
  } else {
    button.disabled = true
    button.textContent = '正在准备相机…'
  }
}

function supportsSpatialAR() {
  const xr = window.XR8
  if (!xr?.XrDevice?.isDeviceBrowserCompatible || !xr?.XrConfig?.device) return true
  try {
    return xr.XrDevice.isDeviceBrowserCompatible({allowedDevices: xr.XrConfig.device().MOBILE_AND_HEADSETS})
  } catch { return true }
}

function failARStart(message) {
  if (running || arAttemptFailed) return
  arAttemptFailed = true
  clearTimeout(arStartupTimer)
  arStartupTimer = null
  try { window.XR8?.stop?.() } catch {}
  $('startup').classList.remove('hidden')
  $('start-ar').disabled = false
  $('start-ar').textContent = '刷新后重试'
  $('start-ar').onclick = () => location.reload()
  $('approve-join').disabled = true
  pill('启动失败')
  status(message)
}

function playRemoteAudio(incoming, track) {
  if (track.kind !== 'audio') return
  const audio = $('remote-audio')
  audio.srcObject = incoming || new MediaStream([track])
  audio.play().catch(() => { $('audio-status').textContent = '对方语音已连接；请点击页面以播放声音' })
}
document.addEventListener('pointerdown', () => {
  const audio = $('remote-audio')
  if (audio.srcObject && audio.paused) audio.play().catch(() => {})
}, {passive: true})

room = connectRoom('phone', resumeCode, async msg => {
  try {
    if (msg.type === 'joined') {
      code = msg.room
      roomCreator = msg.createdBy === 'expert' ? 'expert' : 'phone'
      sessionStorage.setItem(`pointhere-room-${code}`, msg.token)
      history.replaceState(null, '', `/phone.html?room=${code}${forceRelay ? '&relay=1' : ''}${simulationEnabled ? '&simulate=1' : ''}`)
      $('room-code').textContent = code
      $('copy-link').classList.toggle('hidden', roomCreator === 'expert')
      $('copy-link').disabled = roomCreator === 'expert'
      if (roomCreator === 'expert' && !simulationEnabled) $('startup').classList.add('hidden')
      status(roomCreator === 'expert' ? '已进入房间，等待确认共享' : '房间已创建，把链接发给要查看画面的人')
    } else if (msg.type === 'join-request') {
      peerOnline = true
      $('join-request-text').textContent = '对方已进入房间，允许共享相机画面和语音吗？'
      $('join-request').classList.remove('hidden')
      updateApprovalButton()
      status('请确认是否共享画面和语音')
    } else if (msg.type === 'approved') {
      approved = true
      iceServers = msg.iceServers
      $('join-request').classList.add('hidden')
      status('已允许共享，正在连接音视频')
    } else if (msg.type === 'media-ready') {
      helperReady = true
      startPeer()
    } else if (msg.type === 'peer-left') {
      peerOnline = false; approved = false; helperReady = false
      peer?.close(); peer = null
      $('remote-audio').srcObject = null
      $('join-request').classList.add('hidden')
      status('对方已离开，等待重新加入')
    } else if (msg.type === 'signal') {
      await peer?.receive(msg.signal)
    } else if (msg.type === 'freeze-request') {
      if (!running) return send({type: 'freeze-result', id: msg.id, ok: false, reason: '相机尚未启动'})
      if (pendingFreeze) clearTimeout(pendingFreeze.timeout)
      const request = {id: msg.id}
      request.timeout = setTimeout(() => {
        if (pendingFreeze !== request) return
        pendingFreeze = null
        $('freeze-banner').classList.add('hidden')
        const reason = '未能获取相机画面，请检查手机端并重试'
        status(reason)
        send({type: 'freeze-result', id: request.id, ok: false, reason})
      }, FREEZE_WAIT_MS)
      pendingFreeze = request
      $('freeze-banner').classList.remove('hidden')
      $('freeze-banner').textContent = '请暂时保持手机对准目标，对方正在定位…'
      status('正在截取画面，请保持手机对准目标')
    } else if (msg.type === 'annotate' || msg.type === 'draw-stroke') {
      handleAnnotation(msg)
    } else if (msg.type === 'undo') {
      undo()
    } else if (msg.type === 'clear') {
      clearMarkers()
      status('标注已清除')
    } else if (msg.type === 'ended') {
      status(msg.reason)
      peer?.close(); peer = null
    } else if (msg.type === 'error') {
      terminalMessage = msg.message === '房间不存在或邀请已过期'
        ? '邀请链接无效或已过期，请让对方重新创建房间并发送新的相机邀请链接'
        : msg.message
      if (msg.message === '房间不存在或邀请已过期') {
        $('room-code').textContent = '无效'
        $('start-ar').disabled = true
        $('start-ar').textContent = '邀请已失效'
        $('start-sim').disabled = true
        $('approve-join').disabled = true
      }
      status(terminalMessage)
    }
  } catch (error) { status(`连接处理失败：${error.message}`) }
}, state => {
  if (state !== 'connected') {
    approved = false; helperReady = false
    peer?.close(); peer = null
    $('remote-audio').srcObject = null
    status(terminalMessage || '信令服务未连接，请刷新页面')
  }
}, resumeToken)

function startPeer(allowVoiceOnly = false) {
  if (forceRelay || !approved || !helperReady || peer || !running) return
  if (!stream && !allowVoiceOnly) {
    if (!voiceOnlyTimer) voiceOnlyTimer = setTimeout(() => { voiceOnlyTimer = null; startPeer(true) }, 2000)
    return
  }
  clearTimeout(voiceOnlyTimer); voiceOnlyTimer = null
  if (!stream && !micStream) return status('浏览器无法建立音视频连接；仍可使用低帧率画面标注')
  peer = createPeer(signal => send({type: 'signal', signal}), playRemoteAudio, state => {
    if (state === 'connected' && !pendingFreeze && !frozen) status('实时视频已连接，对方可以标注画面')
    if (state === 'failed') status('音视频直连失败；请检查 TURN 配置或网络，画面将退回低帧率预览')
  }, iceServers)
  if (stream) peer.addStream(stream)
  if (micStream) peer.addStream(micStream)
  peer.offer().catch(error => status(`音视频连接失败：${error.message}`))
}

function updateSharedFrame() {
  const now = performance.now()
  if (now - lastSharedFrame < 80 && !pendingFreeze) return
  const width = canvas.width || canvas.clientWidth
  const height = canvas.height || canvas.clientHeight
  if (width < 160 || height < 120) return
  const scale = Math.min(1, 960 / Math.max(width, height))
  const outWidth = Math.max(1, Math.round(width * scale))
  const outHeight = Math.max(1, Math.round(height * scale))
  if (sharedCanvas.width !== outWidth || sharedCanvas.height !== outHeight) {
    sharedCanvas.width = outWidth
    sharedCanvas.height = outHeight
  }
  sharedContext.drawImage(canvas, 0, 0, outWidth, outHeight)
  lastSharedFrame = now
  if (!stream && typeof sharedCanvas.captureStream === 'function') {
    try {
      stream = sharedCanvas.captureStream(12)
      if (peer) {
        peer.addStream(stream)
        peer.offer().catch(error => status(`视频补连失败：${error.message}`))
      } else startPeer()
    } catch (error) { console.warn('Composited WebRTC capture unavailable; using relay', error) }
  }
}

function snapshotPose() {
  if (mode === 'simulate') return {x: sim.x, y: sim.y}
  return camera ? {position: camera.position.clone(), quaternion: camera.quaternion.clone()} : null
}

function captureFreeze() {
  const request = pendingFreeze
  if (!request) return
  const width = canvas.width || canvas.clientWidth
  const height = canvas.height || canvas.clientHeight
  if (width < 160 || height < 120) return
  const scale = Math.min(1, 1280 / Math.max(width, height))
  const copy = document.createElement('canvas')
  copy.width = Math.round(width * scale)
  copy.height = Math.round(height * scale)
  copy.getContext('2d').drawImage(canvas, 0, 0, copy.width, copy.height)
  const image = copy.toDataURL('image/jpeg', 0.72)
  clearTimeout(request.timeout)
  pendingFreeze = null
  frozen = {id: request.id, pose: snapshotPose(), frame: mode === 'ar' ? sampleFrame(copy) : null}
  if (mode === 'ar') camera.updateMatrixWorld(true)
  const arrows = markers.filter(marker => marker.type === 'arrow').map(marker => {
    if (mode === 'simulate') return {id: marker.id, x: (marker.x - sim.x) / width, y: (marker.y - sim.y) / height}
    const projected = marker.object.position.clone().project(camera)
    return {id: marker.id, x: (projected.x + 1) / 2, y: (1 - projected.y) / 2, z: projected.z}
  }).filter(arrow => arrow.x >= 0 && arrow.x <= 1 && arrow.y >= 0 && arrow.y <= 1 && (arrow.z === undefined || (arrow.z >= -1 && arrow.z <= 1)))
  send({type: 'frozen-frame', id: request.id, kind: 'spatial', image, width: copy.width, height: copy.height, arrows, trackingReady: mode !== 'ar' || tracking === 'NORMAL'})
  $('freeze-banner').textContent = '请暂时保持手机对准目标，对方正在定位…'
  status('冻结画面已发送；请保持手机不动')
}

function movedSinceFreeze() {
  if (!frozen?.pose) return true
  if (mode === 'simulate') return Math.hypot(sim.x - frozen.pose.x, sim.y - frozen.pose.y) > 40
  if (!camera) return true
  return camera.position.distanceTo(frozen.pose.position) > FREEZE_MOVE_METERS || camera.quaternion.angleTo(frozen.pose.quaternion) > THREE.MathUtils.degToRad(FREEZE_TURN_DEGREES)
}

function failAnnotation(msg, reason) {
  send({type: 'annotation-result', ok: false, reason, id: msg.id})
  status(reason)
}

function flushPendingAnnotations(recovered) {
  clearTimeout(annotationRecoveryTimer)
  annotationRecoveryTimer = null
  const queued = pendingAnnotations.splice(0)
  for (const msg of queued) {
    if (recovered) handleAnnotation(msg)
    else failAnnotation(msg, '空间跟踪尚未恢复，请保持手机对准目标后重试标注')
  }
}

function handleAnnotation(msg) {
  if (mode === 'ar' && frozen?.id === msg.id && tracking !== 'NORMAL'
    && performance.now() - lastNormalTrackingAt < TRACKING_GRACE_MS) {
    pendingAnnotations.push(msg)
    if (!annotationRecoveryTimer) {
      annotationRecoveryTimer = setTimeout(() => flushPendingAnnotations(false), ANNOTATION_RECOVERY_MS)
      status('跟踪短暂波动，恢复后会自动放置标注')
      send({type: 'status', message: '手机跟踪短暂波动，正在等待恢复后放置标注'})
    }
    return
  }
  if (msg.type === 'annotate') annotate(msg)
  else drawStroke(msg)
}

function canAnnotate(msg) {
  if (!frozen || msg.id !== frozen.id) return failAnnotation(msg, '画面已过期，请重新冻结')
  if (mode === 'ar' && tracking !== 'NORMAL') return failAnnotation(msg, '空间跟踪丢失，请重新扫描环境')
  if (movedSinceFreeze()) {
    $('freeze-banner').classList.add('hidden')
    return failAnnotation(msg, '手机已移动，请重新冻结画面后点击')
  }
  return true
}

function validPoint(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1
}

function alignedFrozenPoints(points, msg) {
  if (mode !== 'ar') return points
  const center = points.reduce((sum, [x, y]) => ({x: sum.x + x, y: sum.y + y}), {x: 0, y: 0})
  center.x /= points.length; center.y /= points.length
  const alignment = alignFrames(frozen.frame, sampleFrame(canvas), center)
  if (!alignment) {
    const still = camera.position.distanceTo(frozen.pose.position) < UNTEXTURED_MOVE_METERS
      && camera.quaternion.angleTo(frozen.pose.quaternion) < THREE.MathUtils.degToRad(UNTEXTURED_TURN_DEGREES)
    if (!still) {
      failAnnotation(msg, '冻结画面与当前画面对不齐，请重新冻结；尽量对准有纹理的表面')
      return null
    }
    return points
  }
  const shifted = points.map(point => shiftPoint(point, alignment))
  if (!shifted.every(([x, y]) => validPoint(x, y))) {
    failAnnotation(msg, '目标已移出当前画面，请重新冻结')
    return null
  }
  return shifted
}

function hitAt(x, y) {
  let hits = window.XR8.XrController.hitTest(x, y)
  if (!hits.length) hits = window.XR8.XrController.hitTest(x, y, ['FEATURE_POINT'])
  return hits.find(item => item.type === 'DETECTED_SURFACE') || hits.find(item => item.type === 'FEATURE_POINT') || hits.find(item => item.type === 'ESTIMATED_SURFACE')
}

function anchorNear(position) {
  return performance.now() - lastWorldPointsAt < 750 ? createFeatureAnchor(position, worldPoints) : null
}

function updateSpatialMarkers() {
  if (mode !== 'ar') return
  const now = performance.now()
  if (tracking !== 'NORMAL') {
    if (markers.length && now - lastNormalTrackingAt < TRACKING_GRACE_MS) {
      pill('跟踪波动 · 保持上次位置')
      return
    }
    markers.forEach(marker => { marker.object.visible = false })
    pill('正在定位 · 标注暂时隐藏，请缓慢扫描')
    return
  }
  lastNormalTrackingAt = now
  let missing = false, unanchored = false
  for (const marker of markers) {
    if (!marker.anchor) {
      marker.object.visible = true
      unanchored = true
      continue
    }
    const offset = estimateAnchorOffset(marker.anchor, worldPoints)
    if (offset && now - lastWorldPointsAt < 750) {
      const target = marker.basePosition.clone().add(new THREE.Vector3(offset.x, offset.y, offset.z))
      if (marker.object.position.distanceTo(target) > MAX_ANCHOR_JUMP_METERS) {
        marker.object.visible = true
        missing = true
        continue
      }
      marker.object.position.lerp(target, 0.2)
      marker.object.visible = true
      marker.anchorLastSeen = now
    } else {
      marker.object.visible = true
      if (now - marker.anchorLastSeen > 1200) missing = true
    }
  }
  pill(missing ? '跟踪正常 · 标注保持上次位置，请确认' : unanchored ? '跟踪正常 · 部分标注无补偿' : markers.length ? '跟踪正常 · 特征点补偿中' : '跟踪正常', !missing && !unanchored)
}

function annotate(msg) {
  if (!canAnnotate(msg)) return
  const x = Number(msg.x), y = Number(msg.y)
  if (!validPoint(x, y)) return failAnnotation(msg, '点击坐标无效')
  const existing = msg.markerId ? markers.find(marker => marker.id === msg.markerId && marker.type === 'arrow') : null
  if (msg.markerId && !existing) return failAnnotation(msg, '箭头已不存在，请重新冻结')
  const markerId = existing?.id || crypto.randomUUID()
  if (mode === 'simulate') {
    const next = {x: x * canvas.width + sim.x, y: y * canvas.height + sim.y}
    if (existing) {
      actions.push({type: 'move', markerId, previous: {x: existing.x, y: existing.y}})
      Object.assign(existing, next)
    } else {
      markers.push({id: markerId, type: 'arrow', ...next})
      actions.push({type: 'add', markerId})
    }
  } else {
    const aligned = alignedFrozenPoints([[x, y]], msg)
    if (!aligned) return
    const hit = hitAt(...aligned[0])
    if (!hit?.position) return failAnnotation(msg, '该位置没有检测到可用的真实表面，请换一个有纹理的较大位置')
    const next = new THREE.Vector3(hit.position.x, hit.position.y, hit.position.z)
    const anchor = anchorNear(next)
    if (existing) {
      actions.push({type: 'move', markerId, previous: {position: existing.object.position.clone(), basePosition: existing.basePosition.clone(), anchor: existing.anchor, anchorLastSeen: existing.anchorLastSeen}})
      existing.basePosition.copy(next)
      existing.anchor = anchor
      existing.anchorLastSeen = performance.now()
      existing.object.position.copy(next)
    } else {
      const arrow = makeArrow(markers.length + 1)
      arrow.position.copy(next)
      scene.add(arrow)
      markers.push({id: markerId, type: 'arrow', object: arrow, basePosition: next, anchor, anchorLastSeen: performance.now()})
      actions.push({type: 'add', markerId})
    }
  }
  $('freeze-banner').classList.add('hidden')
  const anchored = mode === 'ar' ? !!markers.find(marker => marker.id === markerId)?.anchor : null
  status(anchored === false ? '空间标注已放置，但附近特征点不足，移动后可能漂移' : '空间标注已放置，请移动手机检查稳定性')
  send({type: 'annotation-result', ok: true, count: markers.length, id: msg.id, kind: 'arrow', action: existing ? 'moved' : 'added', markerId, anchored})
}

function drawStroke(msg) {
  if (!canAnnotate(msg)) return
  if (!Array.isArray(msg.points) || msg.points.length < 2 || msg.points.length > 120 || !msg.points.every(point => Array.isArray(point) && validPoint(Number(point[0]), Number(point[1])))) {
    return failAnnotation(msg, '笔迹数据无效')
  }
  const markerId = crypto.randomUUID()
  const points = msg.points.map(point => [Number(point[0]), Number(point[1])])
  let kept = points.length
  if (mode === 'simulate') {
    markers.push({id: markerId, type: 'stroke', points: points.map(([x, y]) => ({x: x * canvas.width + sim.x, y: y * canvas.height + sim.y}))})
  } else {
    const aligned = alignedFrozenPoints(points, msg)
    if (!aligned) return
    const hits = aligned.map(([x, y]) => hitAt(x, y)?.position).filter(Boolean)
    const projected = projectStrokeOnPlane(aligned, hits, camera)
    if (!projected) return failAnnotation(msg, '笔迹没有命中足够的定位点，请换较大且有纹理的平面')
    kept = projected.hitCount
    const group = new THREE.Group()
    const center = projected.points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(projected.points.length)
    group.position.copy(center)
    const material = new THREE.MeshBasicMaterial({color: 0xff4056, depthTest: false, depthWrite: false})
    const path = projected.points.map(point => point.clone().sub(center))
    const curve = new THREE.CatmullRomCurve3(path)
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, path.length * 3), 0.006, 5, false), material)
    mesh.renderOrder = 12
    group.add(mesh)
    const anchor = anchorNear(center)
    scene.add(group)
    markers.push({id: markerId, type: 'stroke', object: group, basePosition: center, anchor, anchorLastSeen: performance.now()})
  }
  actions.push({type: 'add', markerId})
  $('freeze-banner').classList.add('hidden')
  const anchored = mode === 'ar' ? !!markers.find(marker => marker.id === markerId)?.anchor : null
  status(`空间笔迹已放置；${kept}/${points.length} 个采样点提供深度，线条按局部平面保持形状${anchored === false ? '，附近特征点不足' : ''}`)
  send({type: 'annotation-result', ok: true, count: markers.length, id: msg.id, kind: 'stroke', kept, total: points.length, anchored})
}

function undo() {
  const action = actions.pop()
  if (!action) return send({type: 'annotation-result', ok: false, reason: '没有可撤销的操作', kind: 'undo'})
  const index = markers.findIndex(marker => marker.id === action.markerId)
  const marker = markers[index]
  if (action.type === 'add' && marker) {
    if (mode === 'ar') disposeMarker(marker)
    markers.splice(index, 1)
  } else if (action.type === 'move' && marker) {
    if (mode === 'simulate') Object.assign(marker, action.previous)
    else {
      marker.object.position.copy(action.previous.position)
      marker.basePosition.copy(action.previous.basePosition)
      marker.anchor = action.previous.anchor
      marker.anchorLastSeen = action.previous.anchorLastSeen
    }
  }
  status('已撤销上一步操作')
  send({type: 'annotation-result', ok: true, kind: 'undo', count: markers.length})
}

function disposeMarker(marker) {
  scene.remove(marker.object)
  marker.object.traverse(object => {
    object.geometry?.dispose()
    const materials = Array.isArray(object.material) ? object.material : [object.material]
    materials.forEach(material => {
      material?.map?.dispose()
      material?.dispose()
    })
  })
}

function makeArrow(number) {
  const group = new THREE.Group()
  const red = new THREE.MeshBasicMaterial({color: 0xff3b4e, depthTest: false})
  const white = new THREE.MeshBasicMaterial({color: 0xffffff, depthTest: false})
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.13, 12), red)
  shaft.position.y = 0.13
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.075, 20), red)
  tip.rotation.z = Math.PI
  tip.position.y = 0.035
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.017, 12, 12), white)
  dot.position.y = 0.008
  const badgeCanvas = document.createElement('canvas')
  badgeCanvas.width = badgeCanvas.height = 128
  const ctx = badgeCanvas.getContext('2d')
  ctx.fillStyle = '#ff3b4e'; ctx.beginPath(); ctx.arc(64, 64, 56, 0, 2 * Math.PI); ctx.fill()
  ctx.fillStyle = 'white'; ctx.font = 'bold 72px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(number), 64, 69)
  const badge = new THREE.Sprite(new THREE.SpriteMaterial({map: new THREE.CanvasTexture(badgeCanvas), depthTest: false}))
  badge.position.y = 0.25; badge.scale.set(0.12, 0.12, 1)
  group.add(shaft, tip, dot, badge)
  group.traverse(object => { object.renderOrder = 10 })
  return group
}

function clearMarkers() {
  if (mode === 'ar') markers.forEach(disposeMarker)
  markers.length = 0
  actions.length = 0
  frozen = null
  $('freeze-banner').classList.add('hidden')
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
  $('start-ar').disabled = true
  $('start-ar').textContent = '正在加载 AR 引擎…'
  try {
    await loadScript('https://cdn.jsdelivr.net/npm/@8thwall/xrextras@1/dist/xrextras.js')
    await loadScript('https://cdn.jsdelivr.net/npm/@8thwall/landing-page@1/dist/landing-page.js')
    const loaded = new Promise(resolve => window.addEventListener('xrloaded', resolve, {once: true}))
    await loadScript('https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1/dist/xr.js', true)
    if (!window.XR8) {
      await Promise.race([loaded, new Promise((_, reject) => setTimeout(() => reject(new Error('8th Wall 引擎加载超时')), 30000))])
    }
    arCompatible = supportsSpatialAR()
    if (!arCompatible) {
      $('start-ar').disabled = true
      $('start-ar').textContent = '请用手机打开相机'
      updateApprovalButton()
      status('当前设备或浏览器不支持空间 AR 相机；请用兼容的 iPhone Safari 或 Android Chrome 打开')
      return
    }
    arReady = true
    if (!terminalMessage) {
      $('start-ar').disabled = false
      $('start-ar').textContent = '打开相机'
    }
    if (!terminalMessage) updateApprovalButton()
  } catch (error) {
    $('start-ar').textContent = 'AR 引擎不可用'
    if (peerOnline) $('approve-join').textContent = '相机不可用'
    if (!running && !terminalMessage) status(`AR 引擎加载失败：${error.message}`)
  }
}

async function startAR() {
  if (running || terminalMessage) return
  if (!arCompatible) return status('当前设备不支持空间 AR；请用手机浏览器打开相机端')
  if (!arReady) return status('AR 引擎尚未加载完成')
  if (!isSecureContext) return status('需要 HTTPS 或 localhost 才能打开相机')
  $('start-ar').disabled = true
  status('正在启动 AR 相机…')
  await acquireMicrophone()
  try {
    arAttemptFailed = false
    arStartupTimer = setTimeout(() => failARStart('AR 相机启动超时。请检查相机权限、关闭其他占用相机的页面，再刷新重试'), 25000)
    mode = 'ar'
    $('mode-badge').textContent = '· 真实 AR'
    window.XR8.XrController.configure({scale: 'absolute', enableWorldPoints: true})
    window.XR8.addCameraPipelineModules([
      window.XR8.GlTextureRenderer.pipelineModule(),
      window.XR8.Threejs.pipelineModule(),
      window.XR8.XrController.pipelineModule(),
      window.XRExtras.FullWindowCanvas.pipelineModule(),
      window.XRExtras.Loading.pipelineModule(),
      window.XRExtras.RuntimeError.pipelineModule(),
      {
        name: 'remote-guidance',
        onStart: () => {
          if (arAttemptFailed) return
          const xrScene = window.XR8.Threejs.xrScene()
          scene = xrScene.scene; camera = xrScene.camera
          camera.position.set(0, 0, 0)
          window.XR8.XrController.updateCameraProjectionMatrix({origin: camera.position, facing: camera.quaternion})
          running = true
          clearTimeout(arStartupTimer)
          arStartupTimer = null
          startPeer()
          $('startup').classList.add('hidden')
          $('clear-phone').disabled = false
          $('end-phone').disabled = false
          status(peerOnline && !approved ? '相机已启动，请点“允许共享”让对方看到画面' : '相机已启动，请缓慢扫描真实表面')
        },
        onCameraStatusChange: ({status: cameraStatus}) => {
          if (arAttemptFailed || running) return
          if (cameraStatus === 'failed') failARStart('相机开启失败，请检查浏览器相机权限和设备占用后刷新重试')
          else if (cameraStatus === 'requesting') status('正在等待相机授权…')
          else if (cameraStatus === 'hasStream') status('已取得相机，正在启动 AR…')
          else if (cameraStatus === 'hasVideo') status('相机画面已打开，正在建立空间跟踪…')
        },
        onException: error => failARStart(`AR 初始化失败：${error?.message || error?.error?.message || '请检查设备兼容性后刷新重试'}`),
        onUpdate: ({processCpuResult}) => {
          const reality = processCpuResult?.reality
          const next = reality?.trackingStatus
          if (next) {
            tracking = next
          }
          if (Array.isArray(reality?.worldPoints)) {
            worldPoints = indexWorldPoints(reality.worldPoints)
            lastWorldPointsAt = performance.now()
          }
          updateSpatialMarkers()
        },
        onRender: () => {
          updateSharedFrame()
          captureFreeze()
          if (tracking === 'NORMAL' && pendingAnnotations.length) flushPendingAnnotations(true)
        },
      },
    ])
    const result = window.XR8.run({canvas})
    result?.catch?.(error => failARStart(`AR 初始化失败：${error.message}`))
  } catch (error) {
    failARStart(`AR 启动失败：${error.message}`)
  }
}

function drawSim() {
  if (mode !== 'simulate') return
  const ctx = sim.ctx, w = canvas.width, h = canvas.height
  ctx.fillStyle = '#13222b'; ctx.fillRect(0, 0, w, h)
  ctx.save(); ctx.translate(-sim.x, -sim.y)
  ctx.fillStyle = '#42545f'; ctx.fillRect(110, 210, 580, 770)
  ctx.fillStyle = '#23313a'; ctx.fillRect(155, 260, 490, 670)
  ctx.fillStyle = '#dce5e7'; ctx.font = 'bold 40px Arial'; ctx.fillText('控制面板', 220, 335)
  for (let row = 0; row < 3; row++) for (let col = 0; col < 2; col++) {
    const x = 260 + col * 220, y = 455 + row * 180
    ctx.fillStyle = '#99aab2'; ctx.beginPath(); ctx.arc(x, y, 69, 0, 2 * Math.PI); ctx.fill()
    ctx.fillStyle = row === 1 && col === 0 ? '#e24a4a' : '#22b3a6'; ctx.beginPath(); ctx.arc(x, y, 44, 0, 2 * Math.PI); ctx.fill()
  }
  markers.forEach((mark, index) => {
    ctx.strokeStyle = '#ff5266'; ctx.lineWidth = 7
    if (mark.type === 'stroke') {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'
      ctx.beginPath()
      mark.points.forEach((point, i) => i ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y))
      ctx.stroke()
      return
    }
    ctx.beginPath(); ctx.arc(mark.x, mark.y, 38, 0, 2 * Math.PI); ctx.stroke()
    ctx.fillStyle = '#ff5266'; ctx.beginPath(); ctx.moveTo(mark.x, mark.y + 4); ctx.lineTo(mark.x - 23, mark.y - 75); ctx.lineTo(mark.x + 23, mark.y - 75); ctx.fill()
    ctx.fillStyle = 'white'; ctx.font = 'bold 26px Arial'; ctx.fillText(String(index + 1), mark.x - 9, mark.y - 87)
  })
  ctx.restore()
  ctx.fillStyle = '#fff'; ctx.font = 'bold 24px Arial'; ctx.fillText('桌面模拟 · 拖动画面模拟手机移动', 22, 45)
  updateSharedFrame()
  captureFreeze()
  requestAnimationFrame(drawSim)
}

async function startSim() {
  await acquireMicrophone()
  mode = 'simulate'; running = true; tracking = 'NORMAL'
  $('mode-badge').textContent = '· 桌面模拟'
  $('startup').classList.add('hidden')
  $('clear-phone').disabled = false; $('end-phone').disabled = false
  canvas.width = 800; canvas.height = 1200
  sim.ctx = canvas.getContext('2d')
  canvas.addEventListener('pointerdown', event => { sim.drag = {x: event.clientX, y: event.clientY}; canvas.setPointerCapture(event.pointerId) })
  canvas.addEventListener('pointermove', event => {
    if (!sim.drag) return
    const scale = canvas.width / canvas.clientWidth
    sim.x -= (event.clientX - sim.drag.x) * scale
    sim.y -= (event.clientY - sim.drag.y) * scale
    sim.drag = {x: event.clientX, y: event.clientY}
  })
  canvas.addEventListener('pointerup', () => { sim.drag = null })
  pill('模拟运行中', true); status(roomCreator === 'expert' ? '桌面模拟已启动，等待共享确认' : '桌面模拟已启动，把链接发给要查看画面的人')
  startPeer()
  drawSim()
}

const relayCanvas = document.createElement('canvas')
const relayContext = relayCanvas.getContext('2d')
setInterval(() => {
  if (!running || !approved || peer?.pc.connectionState === 'connected') return
  const source = sharedCanvas
  const width = source.width
  const height = source.height
  if (!source || !width || !height) return
  const scale = Math.min(1, 720 / Math.max(width, height))
  relayCanvas.width = Math.round(width * scale)
  relayCanvas.height = Math.round(height * scale)
  try {
    relayContext.drawImage(source, 0, 0, relayCanvas.width, relayCanvas.height)
    send({type: 'fallback-frame', image: relayCanvas.toDataURL('image/jpeg', 0.48)})
  } catch (error) { console.warn('Relay preview unavailable', error) }
}, 900)

$('start-ar').onclick = startAR
$('start-sim').onclick = startSim
if (simulationEnabled) $('start-sim').classList.remove('hidden')
$('approve-join').onclick = () => {
  if (!running && !simulationEnabled && !arReady) return
  $('join-request').classList.add('hidden')
  if (!running && !simulationEnabled) startAR()
  send({type: 'approve'})
}
$('reject-join').onclick = () => { $('join-request').classList.add('hidden'); send({type: 'reject'}); status('已拒绝加入') }
$('retry-mic-phone').onclick = acquireMicrophone
$('mute-phone').onclick = () => {
  const track = micStream?.getAudioTracks()[0]
  if (!track) return
  track.enabled = !track.enabled
  $('mute-phone').textContent = track.enabled ? '静音' : '取消静音'
  $('audio-status').textContent = track.enabled ? '麦克风已开启' : '你已静音'
}
$('copy-link').onclick = async () => {
  let link
  try { link = await invitationLink(`/expert.html?room=${code}`) }
  catch (error) { return status(error.message) }
  try { await navigator.clipboard.writeText(link); status('链接已复制，发给要查看画面的人') }
  catch { status(`发给要查看画面的人的链接：${link}`) }
}
$('clear-phone').onclick = () => { clearMarkers(); send({type: 'clear'}); status('标注已清除') }
$('end-phone').onclick = () => {
  send({type: 'end-room'})
  micStream?.getTracks().forEach(track => track.stop())
  stream?.getTracks().forEach(track => track.stop())
  peer?.close()
  if (code) sessionStorage.removeItem(`pointhere-room-${code}`)
  setTimeout(() => { location.href = '/' }, 100)
}
if (!isSecureContext) $('secure-warning').textContent = '真实 AR 需要 HTTPS；localhost 可用于桌面开发。'
prepareAR()
