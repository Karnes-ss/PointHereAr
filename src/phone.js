import {MSG, ERR, END} from './protocol.js'
import * as THREE from 'three'
import {connectRoom, createPeer, connectionNotice, mediaRetry} from './room.js'
import {indexWorldPoints, createFeatureAnchor, estimateAnchorOffset} from './feature-anchor.js'
import {sampleFrame, alignFrames, shiftPoint} from './frame-alignment.js'
import {projectStrokeOnPlane} from './spatial-stroke.js'
import {dropHeight, reducedMotion} from './drop.js'
import {invitationLink} from './share-link.js'
import {watchGlassTone, coverRect} from './glass-tone.js'

window.THREE = THREE
const $ = id => document.getElementById(id)
// Cobalt marks: arrows, number plates and strokes share one colour with the helper's overlay
const markColor = 0x2f5cff, markCss = '#2f5cff'
const canvas = $('camera')
const params = new URLSearchParams(location.search)
const forceRelay = params.get('relay') === '1'
const simulationEnabled = params.get('simulate') === '1'
const requestedCode = params.get('room')
const resumeCode = requestedCode === null ? null
  : /^[A-Z2-9]{6}$/.test(requestedCode.toUpperCase()) ? requestedCode.toUpperCase() : 'INVALID'
const resumeToken = resumeCode && sessionStorage.getItem(`pointhere-room-${resumeCode}`)
let code = ''
// Server messages are short protocol notes; say them the way a person would
const serverText = {
  [ERR.TOO_MANY_ATTEMPTS]: '房间码试错太多次了，请等 10 分钟再加入',
  [ERR.LOGIN_REQUIRED]: '登录后才能创建房间，请先去登录',
  [END.ROOM_EXPIRED]: '房间已过期，请让对方重新发一个链接',
  [ERR.ROLE_TAKEN]: '这个房间已经有一部手机在共享画面了',
}
const friendlyServerText = (code, message) => serverText[code] || message
let roomCreator = 'phone'

let room, peer, peerOnline = false, approved = false, helperReady = false, iceServers, stream, micStream, mode, running = false
let terminalMessage = null, mediaId = null
let voiceOnlyTimer
let scene, camera, tracking = '相机未开启', frozen, pendingFreeze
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
let micPromise = null, mediaEpoch = 0
const markers = []
const actions = []
let worldPoints = new Map(), lastWorldPointsAt = 0
let lastNormalTrackingAt = 0
let pendingAnnotations = [], annotationRecoveryTimer = null
const sim = {x: 0, y: 0, drag: null, ctx: null}
// Desktop simulation shows the same daylight assembly scene as the prototype instead of a camera
const simScene = new Image()
simScene.src = '/sim-scene.jpg'
const sharedCanvas = document.createElement('canvas')
const sharedContext = sharedCanvas.getContext('2d', {alpha: false})
let lastSharedFrame = 0

const notice = connectionNotice($('connection-notice'))
const retryMedia = mediaRetry($('retry-media-phone'), () => {
  if (!approved) return retryMedia.clear()
  status('正在重新连接画面和声音…')
  send({type: MSG.MEDIA_RETRY})
}, () => status('画面和声音没接上，请点“重新连接”再试'))
function stopMedia() {
  retryMedia.clear()
  $('audio-status').textContent = '麦克风已关闭'
  mediaEpoch++
  pill('相机已关闭')
  approved = false; helperReady = false; running = false; mode = null
  peer?.close(); peer = null
  micStream?.getTracks().forEach(track => track.stop())
  stream?.getTracks().forEach(track => track.stop())
  try { window.XR8?.stop?.() } catch {}
  $('remote-audio').srcObject = null
}
function resetConnection() {
  retryMedia.clear()
  approved = false; helperReady = false
  peer?.close(); peer = null
  clearTimeout(pendingFreeze?.timeout); pendingFreeze = null; frozen = null
  clearTimeout(annotationRecoveryTimer); annotationRecoveryTimer = null; pendingAnnotations = []
  $('freeze-banner').classList.add('hidden')
  $('join-request').classList.add('hidden')
  $('remote-audio').srcObject = null
}
function status(message) { $('phone-status').textContent = message }
function pill(message, active = false) {
  $('tracking-pill').textContent = message
  $('tracking-pill').classList.toggle('good', active)
}
function send(message) { room?.send(message) }

async function acquireMicrophone() {
  if (micStream) return
  if (micPromise) return micPromise
  const epoch = mediaEpoch
  $('audio-status').textContent = '正在打开麦克风…'
  micPromise = (async () => {
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})
      if (epoch !== mediaEpoch || terminalMessage) { acquired.getTracks().forEach(track => track.stop()); return }
      micStream = acquired
      $('mute-phone').disabled = false
      $('retry-mic-phone').classList.add('hidden')
      $('audio-status').textContent = '麦克风已开启'
      if (peer) {
        peer.addStream(micStream)
        peer.offer().catch(error => { console.warn(error); status('语音没接上，请稍后再点“开启麦克风”') })
      }
    } catch {
      if (epoch !== mediaEpoch) return
      $('retry-mic-phone').classList.remove('hidden')
      $('audio-status').textContent = '没能打开麦克风。请在浏览器里允许使用麦克风，再点“开启麦克风”'
    } finally { if (epoch === mediaEpoch) micPromise = null }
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
    button.textContent = '这台手机打不开空间相机'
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
  pill('相机没能打开')
  status(message)
}

function playRemoteAudio(incoming, track) {
  if (track.kind !== 'audio') return
  const audio = $('remote-audio')
  audio.srcObject = incoming || new MediaStream([track])
  audio.play().catch(() => { $('audio-status').textContent = '声音还没播放，请点一下屏幕再试' })
}
document.addEventListener('pointerdown', () => {
  const audio = $('remote-audio')
  if (audio.srcObject && audio.paused) audio.play().catch(() => {})
}, {passive: true})

room = connectRoom('phone', resumeCode, async msg => {
  try {
    if (msg.type === MSG.JOINED) {
      code = msg.room
      roomCreator = msg.createdBy === 'expert' ? 'expert' : 'phone'
      sessionStorage.setItem(`pointhere-room-${code}`, msg.token)
      history.replaceState(null, '', `/phone.html?room=${code}${forceRelay ? '&relay=1' : ''}${simulationEnabled ? '&simulate=1' : ''}`)
      $('room-code').textContent = code
      $('copy-link').classList.toggle('hidden', roomCreator === 'expert')
      $('copy-link').disabled = roomCreator === 'expert'
      if (roomCreator === 'expert' && !simulationEnabled) $('startup').classList.add('hidden')
      status(roomCreator === 'expert' ? '已加入房间，请确认是否共享画面' : '房间已创建，把链接发给要帮你看画面的人')
    } else if (msg.type === MSG.JOIN_REQUEST) {
      peerOnline = true
      $('join-request-text').textContent = `${roomCreator === 'expert' ? msg.name || '对方' : '对方'}想看你的画面，允许吗？`
      $('join-request').classList.remove('hidden')
      // Invited and asked before the camera is on: say plainly that nothing is being shared yet
      $('camera-off').classList.toggle('hidden', running)
      updateApprovalButton()
      status('同意后，对方能看到你的相机画面，并和你通话')
    } else if (msg.type === MSG.APPROVED) {
      notice.recovered()
      resetConnection()
      approved = true
      peerOnline = true
      iceServers = msg.iceServers
      $('join-request').classList.add('hidden')
      $('camera-off').classList.add('hidden')
      status('已同意，正在接通画面和声音…')
    } else if (msg.type === MSG.MEDIA_READY) {
      mediaId = msg.mediaId
      peer?.close(); peer = null
      retryMedia.begin()
      helperReady = true
      startPeer()
    } else if (msg.type === MSG.PEER_LEFT) {
      peerOnline = false
      resetConnection()
      notice.wait(msg.reconnectUntil)
      status('对方暂时断开了，正在等待重新连接')
    } else if (msg.type === MSG.SIGNAL) {
      if (msg.mediaId !== mediaId) return
      await peer?.receive(msg.signal)
    } else if (msg.type === MSG.FREEZE_REQUEST) {
      if (!running) return send({type: MSG.FREEZE_RESULT, id: msg.id, ok: false, reason: '相机还没打开'})
      // A hidden page stops drawing frames, so waiting would only time out; tell both sides why right away
      if (document.hidden) {
        status('刚才对方想暂停画面，但这个页面不在前台。请保持这个页面打开')
        return send({type: MSG.FREEZE_RESULT, id: msg.id, ok: false, reason: '对方手机切到了别的应用或锁屏了，请对方回到页面'})
      }
      if (pendingFreeze) clearTimeout(pendingFreeze.timeout)
      const request = {id: msg.id}
      request.timeout = setTimeout(() => {
        if (pendingFreeze !== request) return
        pendingFreeze = null
        $('freeze-banner').classList.add('hidden')
        const reason = '没拿到相机画面，请重新打开相机再试'
        status(reason)
        send({type: MSG.FREEZE_RESULT, id: request.id, ok: false, reason})
      }, FREEZE_WAIT_MS)
      pendingFreeze = request
      $('freeze-banner').classList.remove('hidden')
      $('freeze-banner').textContent = '对方正在标注，请先别动手机'
      status('正在截取画面，请先别动手机')
    } else if (msg.type === MSG.ANNOTATE || msg.type === MSG.DRAW_STROKE) {
      handleAnnotation(msg)
    } else if (msg.type === MSG.UNDO) {
      undo()
    } else if (msg.type === MSG.CLEAR) {
      clearMarkers()
      status('标注已清除')
    } else if (msg.type === MSG.ENDED) {
      terminalMessage = friendlyServerText(msg.code, msg.reason)
      notice.clear()
      stopMedia()
      status(terminalMessage)
    } else if (msg.type === MSG.ERROR) {
      stopMedia()
      terminalMessage = msg.code === ERR.ROOM_NOT_FOUND
        ? '这个链接已经失效了，请让对方重新发一个'
        : friendlyServerText(msg.code, msg.message)
      if (msg.code === ERR.ROOM_NOT_FOUND) {
        $('room-code').textContent = '已失效'
        $('start-ar').disabled = true
        $('start-ar').textContent = '邀请已失效'
        $('start-sim').disabled = true
        $('approve-join').disabled = true
      }
      status(terminalMessage)
    }
  } catch (error) { console.error(error); status('出了点问题，请刷新页面再试') }
}, (state, details) => {
  notice.state(state, details)
  if (state === 'reconnecting') { resetConnection(); status('网络断了，正在重新连接…') }
  if (state === 'expired') {
    terminalMessage = '没能连回来，请重新创建房间'
    stopMedia(); status(terminalMessage)
  }
}, resumeToken)

function startPeer(allowVoiceOnly = false) {
  if (forceRelay || !approved || !helperReady || peer || !running) return
  if (!stream && !allowVoiceOnly) {
    if (!voiceOnlyTimer) voiceOnlyTimer = setTimeout(() => { voiceOnlyTimer = null; startPeer(true) }, 2000)
    return
  }
  clearTimeout(voiceOnlyTimer); voiceOnlyTimer = null
  if (!stream && !micStream) return status('网络不太好，画面会卡一些，但对方仍可以标注')
  const id = mediaId
  peer = createPeer(signal => send({type: MSG.SIGNAL, signal, mediaId: id}), playRemoteAudio, state => {
    retryMedia.connection(state)
    if (state === 'connected') status(pendingFreeze ? '画面和声音已接通，对方正在标注，请先别动手机' : '对方已看到你的画面，可以开始标注了')

  }, iceServers)
  if (stream) peer.addStream(stream)
  if (micStream) peer.addStream(micStream)
  const current = peer
  peer.offer().catch(error => { if (peer !== current) return; console.warn(error); retryMedia.connection('failed') })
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
        peer.offer().catch(error => { console.warn(error); status('画面没接上，请检查网络后重试') })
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
  send({type: MSG.FROZEN_FRAME, id: request.id, kind: 'spatial', image, width: copy.width, height: copy.height, arrows, trackingReady: mode !== 'ar' || tracking === 'NORMAL'})
  $('freeze-banner').textContent = '对方正在标注，请先别动手机'
  status('已把画面发给对方，请先别动手机')
}

function movedSinceFreeze() {
  if (!frozen?.pose) return true
  if (mode === 'simulate') return Math.hypot(sim.x - frozen.pose.x, sim.y - frozen.pose.y) > 40
  if (!camera) return true
  return camera.position.distanceTo(frozen.pose.position) > FREEZE_MOVE_METERS || camera.quaternion.angleTo(frozen.pose.quaternion) > THREE.MathUtils.degToRad(FREEZE_TURN_DEGREES)
}

function failAnnotation(msg, reason) {
  send({type: MSG.ANNOTATION_RESULT, ok: false, reason, id: msg.id})
  status(reason)
}

function flushPendingAnnotations(recovered) {
  clearTimeout(annotationRecoveryTimer)
  annotationRecoveryTimer = null
  const queued = pendingAnnotations.splice(0)
  for (const msg of queued) {
    if (recovered) handleAnnotation(msg)
    else failAnnotation(msg, '对方手机还没认准周围环境，请对方对准目标慢慢移动一下，再标注')
  }
}

function handleAnnotation(msg) {
  if (mode === 'ar' && frozen?.id === msg.id && tracking !== 'NORMAL'
    && performance.now() - lastNormalTrackingAt < TRACKING_GRACE_MS) {
    pendingAnnotations.push(msg)
    if (!annotationRecoveryTimer) {
      annotationRecoveryTimer = setTimeout(() => flushPendingAnnotations(false), ANNOTATION_RECOVERY_MS)
      status('画面晃了一下，稳定后会自动放上标注')
      send({type: MSG.STATUS, message: '对方手机晃了一下，稳定后会自动放上标注'})
    }
    return
  }
  if (msg.type === MSG.ANNOTATE) annotate(msg)
  else drawStroke(msg)
}

function canAnnotate(msg) {
  if (!frozen || msg.id !== frozen.id) return failAnnotation(msg, '这张画面已经过时了，请重新暂停画面')
  if (mode === 'ar' && tracking !== 'NORMAL') return failAnnotation(msg, '对方手机没认出周围环境，请让对方对准目标慢慢扫一扫')
  if (movedSinceFreeze()) {
    $('freeze-banner').classList.add('hidden')
    return failAnnotation(msg, '对方手机已经移动，请重新暂停画面再点')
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
      failAnnotation(msg, '暂停的画面和现在的画面对不上，请重新暂停画面；尽量对着有图案或细节的地方')
      return null
    }
    return points
  }
  const shifted = points.map(point => shiftPoint(point, alignment))
  if (!shifted.every(([x, y]) => validPoint(x, y))) {
    failAnnotation(msg, '要指的位置已经不在画面里了，请重新暂停画面')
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
      pill('画面不稳 · 标注先停在原处')
      return
    }
    markers.forEach(marker => { marker.object.visible = false })
    pill('正在识别环境 · 请慢慢移动手机')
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
  pill(missing ? '已识别环境 · 请确认标注位置' : unanchored ? '已识别环境 · 部分标注可能偏移' : markers.length ? '已识别环境 · 正在校准标注' : '已识别环境', !missing && !unanchored)
}

function annotate(msg) {
  if (!canAnnotate(msg)) return
  const x = Number(msg.x), y = Number(msg.y)
  if (!validPoint(x, y)) return failAnnotation(msg, '这个位置没点准，请重新点')
  const existing = msg.markerId ? markers.find(marker => marker.id === msg.markerId && marker.type === 'arrow') : null
  if (msg.markerId && !existing) return failAnnotation(msg, '这个箭头已经不在了，请重新暂停画面')
  const markerId = existing?.id || crypto.randomUUID()
  if (mode === 'simulate') {
    const next = {x: x * canvas.width + sim.x, y: y * canvas.height + sim.y}
    if (existing) {
      actions.push({type: 'move', markerId, previous: {x: existing.x, y: existing.y}})
      Object.assign(existing, next)
    } else {
      markers.push({id: markerId, type: 'arrow', ...next, droppedAt: reducedMotion() ? null : performance.now()})
      actions.push({type: 'add', markerId})
    }
  } else {
    const aligned = alignedFrozenPoints([[x, y]], msg)
    if (!aligned) return
    const hit = hitAt(...aligned[0])
    if (!hit?.position) return failAnnotation(msg, '这里没找到能放箭头的表面，换一个有图案、面积大一点的地方试试')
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
      if (!reducedMotion()) arrow.userData.droppedAt = performance.now()
      scene.add(arrow)
      markers.push({id: markerId, type: 'arrow', object: arrow, basePosition: next, anchor, anchorLastSeen: performance.now()})
      actions.push({type: 'add', markerId})
    }
  }
  $('freeze-banner').classList.add('hidden')
  const anchored = mode === 'ar' ? !!markers.find(marker => marker.id === markerId)?.anchor : null
  status(anchored === false ? '箭头已放好，但这里能参照的细节较少，手机移动后可能会偏' : '箭头已放好，慢慢移动手机看看它是否还在原处')
  send({type: MSG.ANNOTATION_RESULT, ok: true, count: markers.length, id: msg.id, kind: 'arrow', action: existing ? 'moved' : 'added', markerId, anchored})
}

function drawStroke(msg) {
  if (!canAnnotate(msg)) return
  if (!Array.isArray(msg.points) || msg.points.length < 2 || msg.points.length > 120 || !msg.points.every(point => Array.isArray(point) && validPoint(Number(point[0]), Number(point[1])))) {
    return failAnnotation(msg, '这条线没画好，请重新画')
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
    if (!projected) return failAnnotation(msg, '这条线没能贴到实物上，换一个有图案、面积大一点的平面再画')
    kept = projected.hitCount
    const group = new THREE.Group()
    const center = projected.points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(projected.points.length)
    group.position.copy(center)
    const material = new THREE.MeshBasicMaterial({color: markColor, depthTest: false, depthWrite: false})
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
  status(`线条已画好${anchored === false ? '，但这里能参照的细节较少，手机移动后可能会偏' : ''}`)
  send({type: MSG.ANNOTATION_RESULT, ok: true, count: markers.length, id: msg.id, kind: 'stroke', kept, total: points.length, anchored})
}

function undo() {
  const action = actions.pop()
  if (!action) return send({type: MSG.ANNOTATION_RESULT, ok: false, reason: '没有可以撤销的了', kind: 'undo'})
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
  status('已撤销上一步')
  send({type: MSG.ANNOTATION_RESULT, ok: true, kind: 'undo', count: markers.length})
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
  const mark = new THREE.MeshBasicMaterial({color: markColor, depthTest: false})
  const white = new THREE.MeshBasicMaterial({color: 0xffffff, depthTest: false})
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.13, 12), mark)
  shaft.position.y = 0.13
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.075, 20), mark)
  tip.rotation.z = Math.PI
  tip.position.y = 0.035
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.017, 12, 12), white)
  dot.position.y = 0.008
  const badgeCanvas = document.createElement('canvas')
  badgeCanvas.width = badgeCanvas.height = 128
  const ctx = badgeCanvas.getContext('2d')
  ctx.fillStyle = markCss; ctx.beginPath(); ctx.arc(64, 64, 56, 0, 2 * Math.PI); ctx.fill()
  ctx.fillStyle = 'white'; ctx.font = 'bold 72px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(number), 64, 69)
  const badge = new THREE.Sprite(new THREE.SpriteMaterial({map: new THREE.CanvasTexture(badgeCanvas), depthTest: false}))
  badge.position.y = 0.25; badge.scale.set(0.12, 0.12, 1)
  // The body sits in its own group so the drop moves it while the group keeps the contact point
  const body = new THREE.Group()
  body.add(shaft, tip, dot, badge)
  group.add(body)
  group.userData.body = body
  group.traverse(object => { object.renderOrder = 10 })
  return group
}

const DROP_FALL = 0.07
function animateDrops() {
  const now = performance.now()
  for (const marker of markers) {
    const data = marker.object?.userData
    if (!data?.droppedAt) continue
    const height = dropHeight(now - data.droppedAt)
    data.body.position.y = height * DROP_FALL
    if (!height && now - data.droppedAt >= 1000) data.droppedAt = null
  }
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
  $('start-ar').textContent = '正在准备相机…'
  try {
    await loadScript('https://cdn.jsdelivr.net/npm/@8thwall/xrextras@1/dist/xrextras.js')
    await loadScript('https://cdn.jsdelivr.net/npm/@8thwall/landing-page@1/dist/landing-page.js')
    const loaded = new Promise(resolve => window.addEventListener('xrloaded', resolve, {once: true}))
    await loadScript('https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1/dist/xr.js', true)
    if (!window.XR8) {
      await Promise.race([loaded, new Promise((_, reject) => setTimeout(() => reject(new Error('相机组件加载超时')), 30000))])
    }
    arCompatible = supportsSpatialAR()
    if (!arCompatible) {
      $('start-ar').disabled = true
      $('start-ar').textContent = '请用手机打开相机'
      updateApprovalButton()
      // Desktop simulation is already running; keep its status instead of telling the tester to use a phone
      if (mode !== 'simulate') status('这台设备或浏览器打不开空间相机。请用 iPhone 的 Safari 或安卓手机的 Chrome 打开')
      return
    }
    arReady = true
    if (!terminalMessage) {
      $('start-ar').disabled = false
      $('start-ar').textContent = '打开相机'
    }
    if (!terminalMessage) updateApprovalButton()
  } catch (error) {
    $('start-ar').textContent = '相机暂时不可用'
    if (peerOnline) $('approve-join').textContent = '相机不可用'
    if (!running && !terminalMessage) { console.error(error); status('相机组件没能加载，请检查网络后刷新页面') }
  }
}

async function startAR() {
  if (running || terminalMessage) return
  if (!arCompatible) return status('这台设备打不开空间相机，请用手机打开这个页面')
  if (!arReady) return status('相机还在准备，请稍等')
  if (!isSecureContext) return status('这个地址不能打开相机，请用 https 开头的链接')
  $('start-ar').disabled = true
  status('正在打开相机…')
  await acquireMicrophone()
  if (terminalMessage) return
  try {
    arAttemptFailed = false
    arStartupTimer = setTimeout(() => failARStart('相机打开太久没反应。请允许浏览器使用相机，关掉其他正在用相机的应用，再刷新重试'), 25000)
    mode = 'ar'
    $('mode-badge').textContent = ''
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
          if (arAttemptFailed || terminalMessage) return
          const xrScene = window.XR8.Threejs.xrScene()
          scene = xrScene.scene; camera = xrScene.camera
          camera.position.set(0, 0, 0)
          window.XR8.XrController.updateCameraProjectionMatrix({origin: camera.position, facing: camera.quaternion})
          running = true; $('camera-off').classList.add('hidden')
          clearTimeout(arStartupTimer)
          arStartupTimer = null
          startPeer()
          $('startup').classList.add('hidden')
          $('clear-phone').disabled = false
          $('end-phone').disabled = false
          status(peerOnline && !approved ? '相机已打开，点“允许共享”后对方就能看到画面' : '相机已打开，请对着要处理的地方慢慢移动手机')
        },
        onCameraStatusChange: ({status: cameraStatus}) => {
          if (arAttemptFailed || running) return
          if (cameraStatus === 'failed') failARStart('相机没能打开。请允许浏览器使用相机，关掉其他正在用相机的应用后刷新')
          else if (cameraStatus === 'requesting') status('请在弹出的提示里允许使用相机…')
          else if (cameraStatus === 'hasStream') status('已允许使用相机，正在打开…')
          else if (cameraStatus === 'hasVideo') status('相机已打开，正在识别周围环境…')
        },
        onException: error => { console.error(error); failARStart('相机没能启动，请刷新页面重试') },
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
          animateDrops()
          updateSharedFrame()
          captureFreeze()
          if (tracking === 'NORMAL' && pendingAnnotations.length) flushPendingAnnotations(true)
        },
      },
    ])
    const result = window.XR8.run({canvas})
    result?.catch?.(error => { console.error(error); failARStart('相机没能启动，请刷新页面重试') })
  } catch (error) {
    console.error(error); failARStart('相机没能启动，请刷新页面重试')
  }
}

function drawSim() {
  if (mode !== 'simulate') return
  const ctx = sim.ctx, w = canvas.width, h = canvas.height
  ctx.fillStyle = '#f5f5f7'; ctx.fillRect(0, 0, w, h)
  ctx.save(); ctx.translate(-sim.x, -sim.y)
  // The photo is 1200 x 900; crop a portrait slice around the bracket so nothing is stretched
  if (simScene.complete && simScene.naturalWidth) ctx.drawImage(simScene, 390, 0, 660, 900, -40, 0, 880, 1200)
  markers.forEach((mark, index) => {
    ctx.strokeStyle = markCss; ctx.lineWidth = 7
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
    ctx.fillStyle = markCss
    ctx.fillRect(mark.x - 5.8, mark.y - 90, 11.6, 62)
    ctx.beginPath(); ctx.moveTo(mark.x - 21.6, mark.y - 31); ctx.lineTo(mark.x + 21.6, mark.y - 31); ctx.lineTo(mark.x, mark.y + 5); ctx.fill()
    ctx.beginPath(); ctx.arc(mark.x, mark.y - 120, 25, 0, 2 * Math.PI); ctx.fill()
    ctx.fillStyle = 'white'
    ctx.beginPath(); ctx.arc(mark.x, mark.y, 8, 0, 2 * Math.PI); ctx.fill()
    ctx.font = 'bold 32px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(index + 1), mark.x, mark.y - 118)
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic'
    ctx.restore()
  })
  ctx.restore()
  ctx.fillStyle = 'rgba(255, 255, 255, 0.7)'; ctx.fillRect(12, 14, 444, 44)
  ctx.fillStyle = '#1d1d1f'; ctx.font = 'bold 24px Arial'; ctx.fillText('桌面模拟 · 拖动画面模拟手机移动', 22, 45)
  updateSharedFrame()
  captureFreeze()
  requestAnimationFrame(drawSim)
}

async function startSim() {
  await acquireMicrophone()
  if (terminalMessage) return
  mode = 'simulate'; running = true; $('camera-off').classList.add('hidden'); tracking = 'NORMAL'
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
  pill('模拟运行中', true); status(roomCreator === 'expert' ? '桌面模拟已开始，请确认是否共享画面' : '桌面模拟已开始，把链接发给要帮你看画面的人')
  startPeer()
  drawSim()
}

// Glass tone from the camera picture behind each panel; before the camera runs the screen is dark
watchGlassTone((context, width, height) => {
  if (!running || !sharedCanvas.width) return
  const box = canvas.getBoundingClientRect()
  const shown = coverRect(sharedCanvas.width, sharedCanvas.height, box.width, box.height)
  const kx = width / innerWidth, ky = height / innerHeight
  context.drawImage(sharedCanvas, (box.left + shown.x) * kx, (box.top + shown.y) * ky, shown.w * kx, shown.h * ky)
}, () => document.querySelectorAll('.phone-shell .glass, .connection-notice'))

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
    send({type: MSG.FALLBACK_FRAME, image: relayCanvas.toDataURL('image/jpeg', 0.48)})
  } catch (error) { console.warn('Relay preview unavailable', error) }
}, 900)

$('start-ar').onclick = startAR
$('start-sim').onclick = startSim
if (simulationEnabled) $('start-sim').classList.remove('hidden')
$('approve-join').onclick = () => {
  if (!running && !simulationEnabled && !arReady) return
  $('join-request').classList.add('hidden')
  if (!running && !simulationEnabled) startAR()
  send({type: MSG.APPROVE})
}
$('reject-join').onclick = () => { $('join-request').classList.add('hidden'); send({type: MSG.REJECT}); status('已拒绝，对方看不到你的画面') }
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
  try { await navigator.clipboard.writeText(link); status('链接已复制，发给要帮你看画面的人') }
  catch { status(`没能自动复制，请把这个链接发给对方：${link}`) }
}
$('clear-phone').onclick = () => { clearMarkers(); send({type: MSG.CLEAR}); status('标注已清除') }
$('end-phone').onclick = () => {
  retryMedia.clear()
  send({type: MSG.END_ROOM})
  room.close()
  micStream?.getTracks().forEach(track => track.stop())
  stream?.getTracks().forEach(track => track.stop())
  peer?.close()
  if (code) sessionStorage.removeItem(`pointhere-room-${code}`)
  setTimeout(() => { location.href = '/' }, 100)
}
if (!isSecureContext) $('secure-warning').textContent = '这个地址不能打开相机，请用 https 开头的链接。'
prepareAR()
