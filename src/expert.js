import {connectRoom, createPeer} from './room.js'
import {sampleFrame, alignFrames, shiftPoint} from './frame-alignment.js'
import {invitationLink} from './share-link.js'

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
let room, peer, peerOnline = false, approved = false, iceServers, micStream, frozenId = null, frozen = false, freezeWanted = false, requestedFreezeId = null, rtcConnected = false
let terminalMessage = null
let micPromise = null
let tool = 'arrow', frozenArrows = [], gesture = null, queuedGesture = null
let previewFrame = null
const overlay = $('annotation-overlay')
const overlayContext = overlay.getContext('2d')

function status(message) { $('expert-status').textContent = message }
function peerStatus(online) {
  $('peer-status').textContent = online ? '对方已连接' : '等待对方连接'
  $('peer-status').classList.toggle('good', online)
  $('freeze-btn').disabled = !online
  $('clear-expert').disabled = !online
  $('undo-expert').disabled = !online
}
function send(message) { room?.send(message) }
async function acquireMicrophone() {
  if (micStream) return
  if (micPromise) return micPromise
  $('audio-status').textContent = '正在请求麦克风权限…'
  micPromise = (async () => {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})
      $('mute-expert').disabled = false
      $('enable-mic-expert').classList.add('hidden')
      $('audio-status').textContent = '麦克风已开启'
      if (peer) {
        peer.addStream(micStream)
        peer.offer().catch(error => status(`语音补连失败：${error.message}`))
      }
    } catch {
      $('enable-mic-expert').classList.remove('hidden')
      $('audio-status').textContent = '麦克风未开启，请检查权限后点“开启语音”'
    } finally { micPromise = null }
  })()
  return micPromise
}
document.addEventListener('pointerdown', () => {
  const audio = $('remote-audio')
  if (audio.srcObject && audio.paused) audio.play().catch(() => {})
}, {passive: true})

function newPeer() {
  peer?.close()
  peer = createPeer(signal => send({type: 'signal', signal}), (stream, track) => {
    if (track.kind === 'audio') {
      const audio = $('remote-audio')
      audio.srcObject = stream || new MediaStream([track])
      audio.play().catch(() => { $('audio-status').classList.remove('hidden'); $('audio-status').textContent = '对方语音已连接；请点击页面以播放声音' })
    } else if (track.kind === 'video') {
      $('live-video').srcObject = stream || new MediaStream([track])
      $('live-video').play().catch(() => {})
      $('empty-state').classList.add('hidden')
      if (!frozen && !freezeWanted) status('实时视频已接通，可以冻结画面')
    }
  }, connection => {
    if (connection === 'connected') {
      rtcConnected = true
      $('relay-frame').classList.add('hidden')
      if (!frozen) $('live-video').classList.remove('hidden')
      if (!frozen) $('video-status').textContent = 'WebRTC 实时视频'
    }
    if (connection === 'failed') status('音视频连接失败；画面已改用低帧率预览，请检查 TURN 配置')
  }, iceServers)
  if (micStream) peer.addStream(micStream)
}

function join(raw, create = false) {
  const code = create ? null : raw.trim().toUpperCase()
  if (!create && !/^[A-Z2-9]{6}$/.test(code)) return status('请输入有效的 6 位房间码')
  const locationParams = new URLSearchParams(location.search)
  const ownerToken = !create && locationParams.get('own') === '1' && locationParams.get('room') === code
    ? sessionStorage.getItem(`pointhere-expert-${code}`) : null
  if (!create && locationParams.get('own') === '1' && locationParams.get('room') === code && !ownerToken) {
    return status('此浏览器没有该邀请的创建凭据，请重新创建房间')
  }
  room?.close(); peer?.close(); peer = null
  peerOnline = false; approved = false; rtcConnected = false; peerStatus(false)
  terminalMessage = null
  $('invite-info').classList.add('hidden')
  $('create-room').textContent = '创建房间'
  $('create-room').classList.remove('created')
  micStream?.getTracks().forEach(track => track.stop()); micStream = null
  micPromise = null
  $('mute-expert').disabled = true
  $('mute-expert').textContent = '静音'
  $('enable-mic-expert').classList.remove('hidden')
  $('audio-status').textContent = '点击“开启语音”以允许麦克风'
  if (!create) {
    $('room-input').value = code
    history.replaceState(null, '', `/expert.html?room=${code}${ownerToken ? '&own=1' : ''}`)
  }
  status(create ? '正在创建房间…' : '正在加入房间…')
  const connection = connectRoom('expert', code, async msg => {
    if (room !== connection) return
    try {
      if (msg.type === 'joined') {
        if (msg.token) {
          sessionStorage.setItem(`pointhere-expert-${msg.room}`, msg.token)
          history.replaceState(null, '', `/expert.html?room=${msg.room}&own=1`)
          $('invite-code').textContent = msg.room
          $('room-input').value = ''
          $('create-room').classList.add('created')
          document.querySelector('.join-existing').open = false
          $('invite-info').classList.remove('hidden')
          $('create-room').textContent = '重新创建房间'
          status('房间已创建，等待对方加入')
        } else status('已进入房间，等待对方允许共享')
      } else if (msg.type === 'peer-arrived') {
        $('peer-status').textContent = '等待对方确认共享'
        status('对方已打开邀请链接，请在手机上点“允许共享”')
      } else if (msg.type === 'approved') {
        approved = true; peerOnline = true; iceServers = msg.iceServers
        peerStatus(true)
        status('对方已允许共享，正在连接音视频')
        await acquireMicrophone()
        if (!approved) return
        newPeer()
        send({type: 'media-ready'})
      } else if (msg.type === 'rejected') {
        terminalMessage = '对方拒绝共享画面和语音'
        status(terminalMessage)
        approved = false; peerStatus(false)
      } else if (msg.type === 'peer-left') {
        peerOnline = false; approved = false; rtcConnected = false; peerStatus(false); peer?.close(); peer = null
        $('live-video').srcObject = null; $('video-status').textContent = '视频未连接'
        $('remote-audio').srcObject = null
        $('relay-frame').classList.add('hidden')
        status('对方已离开房间')
      } else if (msg.type === 'signal') {
        if (!approved) return
        if (!peer) newPeer()
        await peer.receive(msg.signal)
      } else if (msg.type === 'ended') {
        approved = false; peerOnline = false; peerStatus(false)
        peer?.close(); peer = null
        micStream?.getTracks().forEach(track => track.stop()); micStream = null
        terminalMessage = msg.reason
        status(terminalMessage)
      } else if (msg.type === 'frozen-frame') {
        if (!freezeWanted || msg.id !== requestedFreezeId) return
        freezeWanted = false; requestedFreezeId = null
        $('freeze-btn').disabled = false
        frozenId = msg.id; frozen = true
        frozenArrows = Array.isArray(msg.arrows) ? msg.arrows : []
        $('freeze-image').src = msg.image
        $('freeze-stage').classList.remove('hidden')
        $('live-video').classList.add('hidden')
        $('relay-frame').classList.add('hidden')
        $('live-btn').disabled = false
        $('freeze-sync').classList.add('hidden')
        $('video-status').textContent = '冻结画面 · 点击目标位置'
        status(msg.trackingReady === false
          ? '画面已冻结；空间跟踪尚未稳定，请保持手机对准目标，待跟踪正常后标注'
          : tool === 'arrow' ? '拖动新箭头，或拖动已有箭头调整位置；请对方暂时保持手机不动' : '在冻结画面上拖动绘画；请对方暂时保持手机不动')
        requestAnimationFrame(syncOverlay)
        if (queuedGesture) {
          const image = $('freeze-image')
          await image.decode()
          if (frozenId !== msg.id || !queuedGesture) return
          const target = queuedGesture.type === 'arrow'
            ? {x: queuedGesture.x, y: queuedGesture.y}
            : queuedGesture.points.reduce((sum, [x, y]) => ({x: sum.x + x / queuedGesture.points.length, y: sum.y + y / queuedGesture.points.length}), {x: 0, y: 0})
          const alignment = alignFrames(previewFrame, sampleFrame(image), target)
          if (!alignment) {
            queuedGesture = null
            drawOverlay()
            status('手机画面已同步；刚才的快速批注未能准确对齐，请在当前画面重画')
          } else {
            if (queuedGesture.type === 'arrow') {
              [queuedGesture.x, queuedGesture.y] = shiftPoint([queuedGesture.x, queuedGesture.y], alignment)
            } else queuedGesture.points = queuedGesture.points.map(point => shiftPoint(point, alignment))
            if (queuedGesture.type === 'arrow'
              ? queuedGesture.x < 0 || queuedGesture.x > 1 || queuedGesture.y < 0 || queuedGesture.y > 1
              : queuedGesture.points.some(([x, y]) => x < 0 || x > 1 || y < 0 || y > 1)) {
              queuedGesture = null
              drawOverlay()
              status('目标已移出同步后的画面，请在当前画面重画')
            } else {
              drawOverlay()
              submitGesture(queuedGesture, frozenId)
            }
          }
        }
        previewFrame = null
      } else if (msg.type === 'freeze-result') {
        if (msg.id !== requestedFreezeId) return
        showLive()
        status(msg.reason)
      } else if (msg.type === 'fallback-frame') {
        if (rtcConnected) return
        $('relay-frame').src = msg.image
        $('empty-state').classList.add('hidden')
        if (!frozen) $('video-status').textContent = '低帧率预览 · WebSocket 中继'
        if (!frozen) {
          $('live-video').classList.add('hidden')
          $('relay-frame').classList.remove('hidden')
        }
      } else if (msg.type === 'annotation-result') {
        queuedGesture = null
        drawOverlay()
        if (msg.ok && msg.kind === 'undo') status(`已撤销，当前有 ${msg.count} 个标注`)
        else if (msg.ok && msg.kind === 'stroke') status(`空间笔迹已放置，${msg.kept}/${msg.total} 个采样点提供定位深度，线条按局部平面保持形状。${msg.anchored === false ? '附近特征点不足，移动后可能漂移。' : '可继续绘画。'}`)
        else if (msg.ok && msg.action === 'moved') status(msg.anchored === false ? '箭头已移动，但附近特征点不足，移动后可能漂移。' : '箭头位置已更新。请移动手机检查。')
        else status(msg.ok ? `定位成功，已放置 ${msg.count} 个标注。${msg.anchored === false ? '附近特征点不足，移动后可能漂移。' : '请让对方移动手机检查。'}` : msg.reason)
        if (msg.ok && msg.kind === 'stroke' && frozen) requestFrozenFrame()
        else if (msg.ok) showLive()
      } else if (msg.type === 'status') status(msg.message)
      else if (msg.type === 'clear') { showLive(); status('对方已清除所有标注') }
      else if (msg.type === 'error') {
        terminalMessage = msg.message
        if (msg.message === '房间不存在或邀请已过期') {
          $('peer-status').textContent = '房间已失效'
          $('invite-info').classList.add('hidden')
          $('create-room').textContent = '创建新房间'
          history.replaceState(null, '', '/expert.html')
          terminalMessage = '原房间已失效，请创建新房间并复制新的相机邀请链接'
        }
        status(terminalMessage)
      }
    } catch (error) { status(`连接处理失败：${error.message}`) }
  }, state => {
    if (room !== connection) return
    if (state !== 'connected') {
      approved = false; peerOnline = false; peerStatus(false)
      peer?.close(); peer = null
      micStream?.getTracks().forEach(track => track.stop()); micStream = null
      $('mute-expert').disabled = true
      $('enable-mic-expert').classList.remove('hidden')
      $('audio-status').textContent = '语音已断开，重新进入房间后可开启'
      $('remote-audio').srcObject = null
      if (!terminalMessage) status('信令服务未连接，请刷新页面')
    }
  }, ownerToken, create)
  room = connection
  return true
}

function showLive() {
  frozen = false; frozenId = null; freezeWanted = false; requestedFreezeId = null
  $('freeze-btn').disabled = !peerOnline
  frozenArrows = []; gesture = null; queuedGesture = null
  previewFrame = null
  $('freeze-sync').classList.add('hidden')
  $('freeze-stage').classList.add('hidden')
  $('live-video').classList.toggle('hidden', !rtcConnected)
  $('relay-frame').classList.toggle('hidden', rtcConnected)
  $('live-btn').disabled = true
  $('video-status').textContent = rtcConnected ? 'WebRTC 实时视频' : '低帧率预览 · WebSocket 中继'
}

function showInstantPreview() {
  const video = $('live-video'), relay = $('relay-frame')
  const source = !relay.classList.contains('hidden') && relay.naturalWidth ? relay : video.videoWidth ? video : relay.naturalWidth ? relay : null
  if (!source) return false
  const width = source.videoWidth || source.naturalWidth
  const height = source.videoHeight || source.naturalHeight
  const scale = Math.min(1, 960 / Math.max(width, height))
  const preview = document.createElement('canvas')
  preview.width = Math.round(width * scale)
  preview.height = Math.round(height * scale)
  try {
    preview.getContext('2d').drawImage(source, 0, 0, preview.width, preview.height)
    $('freeze-image').src = preview.toDataURL('image/jpeg', 0.7)
    previewFrame = sampleFrame(preview)
  } catch { return false }
  frozen = true
  frozenArrows = []
  $('freeze-stage').classList.remove('hidden')
  video.classList.add('hidden')
  relay.classList.add('hidden')
  $('live-btn').disabled = false
  $('freeze-sync').classList.remove('hidden')
  $('video-status').textContent = '画面已暂停 · 正在同步现场画面'
  requestAnimationFrame(syncOverlay)
  return true
}

function requestFrozenFrame() {
  freezeWanted = true
  frozenId = null
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  requestedFreezeId = id
  $('freeze-btn').disabled = true
  if (frozen) $('freeze-sync').classList.remove('hidden')
  send({type: 'freeze-request', id, kind: 'spatial'})
}

function syncOverlay() {
  if (!frozen) return
  const image = $('freeze-image')
  const width = image.clientWidth, height = image.clientHeight
  if (!width || !height) return
  overlay.width = width; overlay.height = height
  overlay.dataset.arrows = JSON.stringify(frozenArrows)
  drawOverlay()
}

function drawOverlay() {
  const width = overlay.width, height = overlay.height
  overlayContext.clearRect(0, 0, width, height)
  if (!frozen) return
  for (const arrow of frozenArrows) {
    const x = arrow.x * width, y = arrow.y * height
    overlayContext.beginPath()
    overlayContext.arc(x, y, 26, 0, Math.PI * 2)
    overlayContext.strokeStyle = '#83ead6'
    overlayContext.lineWidth = 3
    overlayContext.stroke()
  }
  const visibleGesture = gesture || queuedGesture
  if (visibleGesture?.type === 'arrow') {
    const x = visibleGesture.x * width, y = visibleGesture.y * height
    overlayContext.fillStyle = '#ff4056'
    overlayContext.beginPath()
    overlayContext.arc(x, y, 8, 0, Math.PI * 2)
    overlayContext.fill()
    overlayContext.beginPath()
    overlayContext.moveTo(x, y - 8)
    overlayContext.lineTo(x - 14, y - 48)
    overlayContext.lineTo(x + 14, y - 48)
    overlayContext.closePath()
    overlayContext.fill()
  } else if (visibleGesture?.type === 'draw') {
    overlayContext.strokeStyle = '#ff4056'
    overlayContext.lineWidth = 5
    overlayContext.lineCap = 'round'
    overlayContext.lineJoin = 'round'
    overlayContext.beginPath()
    visibleGesture.points.forEach(([x, y], index) => index ? overlayContext.lineTo(x * width, y * height) : overlayContext.moveTo(x * width, y * height))
    overlayContext.stroke()
  }
}

function pointOnOverlay(event) {
  const rect = overlay.getBoundingClientRect()
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  }
}

function setTool(next) {
  tool = next
  $('arrow-tool').classList.toggle('selected', next === 'arrow')
  $('draw-tool').classList.toggle('selected', next === 'draw')
  $('arrow-tool').setAttribute('aria-pressed', String(next === 'arrow'))
  $('draw-tool').setAttribute('aria-pressed', String(next === 'draw'))
  if (frozen) status(next === 'arrow' ? '拖动新箭头，或拖动已有箭头调整位置' : '在冻结画面上拖动绘画')
}

overlay.onpointerdown = event => {
  if (!frozen) return
  if (queuedGesture) return status('上一条标注正在定位，请稍等')
  if (!frozenId && !freezeWanted) return status('冻结画面尚未就绪，请重新冻结')
  event.preventDefault()
  overlay.setPointerCapture(event.pointerId)
  const point = pointOnOverlay(event)
  if (tool === 'draw') gesture = {type: 'draw', points: [[point.x, point.y]]}
  else {
    const existing = frozenArrows.find(arrow => Math.hypot((arrow.x - point.x) * overlay.width, (arrow.y - point.y) * overlay.height) < 32)
    gesture = {type: 'arrow', markerId: existing?.id, x: point.x, y: point.y}
  }
  drawOverlay()
}
overlay.onpointermove = event => {
  if (!gesture) return
  const point = pointOnOverlay(event)
  if (gesture.type === 'arrow') Object.assign(gesture, point)
  else {
    const last = gesture.points.at(-1)
    if (Math.hypot((point.x - last[0]) * overlay.width, (point.y - last[1]) * overlay.height) >= 5) gesture.points.push([point.x, point.y])
  }
  drawOverlay()
}
function submitGesture(completed, id) {
  if (!id) return
  if (completed.type === 'arrow') {
    send({type: 'annotate', id, markerId: completed.markerId, x: completed.x, y: completed.y})
    status(completed.markerId ? '正在移动箭头…' : '正在定位箭头…')
  } else {
    const step = Math.ceil(completed.points.length / 120)
    const points = completed.points.filter((_, index) => index % step === 0)
    if (points.at(-1) !== completed.points.at(-1)) points.push(completed.points.at(-1))
    send({type: 'draw-stroke', id, points})
    status('正在把笔迹贴到真实表面…')
  }
}

overlay.onpointerup = event => {
  if (!gesture) return
  const point = pointOnOverlay(event)
  const completed = gesture
  gesture = null
  if (completed.type === 'arrow') {
    Object.assign(completed, point)
  } else {
    const last = completed.points.at(-1)
    if (Math.hypot((point.x - last[0]) * overlay.width, (point.y - last[1]) * overlay.height) >= 2) completed.points.push([point.x, point.y])
    if (completed.points.length < 2) { status('请拖动画笔绘制一段线条'); drawOverlay(); return }
  }
  if (!frozenId) {
    queuedGesture = completed
    status('标注已记录，正在同步手机画面；完成后会自动定位')
  } else submitGesture(completed, frozenId)
  drawOverlay()
}
overlay.onpointercancel = () => { gesture = null; drawOverlay() }
$('freeze-image').onload = syncOverlay
new ResizeObserver(syncOverlay).observe($('freeze-image'))
$('arrow-tool').onclick = () => setTool('arrow')
$('draw-tool').onclick = () => setTool('draw')
$('mute-expert').onclick = () => {
  const track = micStream?.getAudioTracks()[0]
  if (!track) return
  track.enabled = !track.enabled
  $('mute-expert').textContent = track.enabled ? '静音' : '取消静音'
  $('audio-status').textContent = track.enabled ? '麦克风已开启' : '你已静音'
}
$('undo-expert').onclick = () => { send({type: 'undo'}); showLive(); status('正在撤销…') }

$('join-btn').onclick = () => { if (join($('room-input').value)) acquireMicrophone() }
$('create-room').onclick = () => { join('', true); acquireMicrophone() }
$('enable-mic-expert').onclick = acquireMicrophone
$('copy-phone-link').onclick = async () => {
  const code = $('invite-code').textContent
  let link
  try { link = await invitationLink(`/phone.html?room=${code}`) }
  catch (error) { return status(error.message) }
  try { await navigator.clipboard.writeText(link); status('相机邀请链接已复制，请在手机打开并确认房间码相同') }
  catch { status(`请在手机打开这个相机邀请链接：${link}`) }
}
$('room-input').onkeydown = event => { if (event.key === 'Enter') join($('room-input').value) }
$('freeze-btn').onclick = () => {
  if (!peerOnline) return
  showLive()
  const previewReady = showInstantPreview()
  requestFrozenFrame()
  status(previewReady ? '画面已暂停，正在同步手机端空间位置…' : '正在获取现场画面…')
}
$('live-btn').onclick = () => { showLive(); status('已返回实时画面') }
$('clear-expert').onclick = () => { send({type: 'clear'}); showLive(); status('已请求清除所有标注') }

if (params.has('room')) join(params.get('room') || '')
else if (params.get('create') === '1') join('', true)
