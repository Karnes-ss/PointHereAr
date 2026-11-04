import {MSG, ERR, END} from './protocol.js'
import {connectRoom, createPeer, connectionNotice, mediaRetry} from './room.js'
import {sampleFrame, alignFrames, shiftPoint} from './frame-alignment.js'
import {invitationLink} from './share-link.js'
import qrcode from 'qrcode-generator'
import {watchGlassTone, coverRect, containRect} from './glass-tone.js'

const $ = id => document.getElementById(id)
// Same cobalt as the phone's 3D arrows and strokes
const markColor = '#2f5cff'
const params = new URLSearchParams(location.search)
let room, peer, peerOnline = false, approved = false, iceServers, micStream, frozenId = null, frozen = false, freezeWanted = false, requestedFreezeId = null, rtcConnected = false
let terminalMessage = null, mediaId = null
let micPromise = null, mediaEpoch = 0, approvalEpoch = 0
let tool = 'arrow', frozenArrows = [], gesture = null, queuedGesture = null
let previewFrame = null
let roomCode = ''
const overlay = $('annotation-overlay')
const overlayContext = overlay.getContext('2d')
const freezeStage = $('freeze-stage')
const view = {scale: 1, x: 0, y: 0}
const touches = new Map()
let touchAction = null, pinch = null, touchNavigation = false

function setView(scale, x, y) {
  view.scale = Math.min(4, Math.max(1, scale))
  const maxX = freezeStage.offsetWidth * (view.scale - 1) / 2
  const maxY = freezeStage.offsetHeight * (view.scale - 1) / 2
  view.x = Math.max(-maxX, Math.min(maxX, x))
  view.y = Math.max(-maxY, Math.min(maxY, y))
  freezeStage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
  $('reset-zoom').classList.toggle('hidden', !frozen)
  $('reset-zoom').disabled = view.scale === 1 && view.x === 0 && view.y === 0
}

function resetZoom() {
  const ids = [...touches.keys()]
  touches.clear(); touchAction = null; pinch = null; touchNavigation = false; gesture = null
  for (const id of ids) if (freezeStage.hasPointerCapture(id)) freezeStage.releasePointerCapture(id)
  setView(1, 0, 0)
}

function startPinch() {
  const [a, b] = [...touches.values()]
  if (!a || !b) return
  const mid = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}
  const rect = freezeStage.getBoundingClientRect()
  const center = {x: rect.left + rect.width / 2 - view.x, y: rect.top + rect.height / 2 - view.y}
  pinch = {distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), scale: view.scale, center,
    anchor: {x: (mid.x - center.x - view.x) / view.scale, y: (mid.y - center.y - view.y) / view.scale}}
}

function movePinch() {
  const [a, b] = [...touches.values()]
  if (!pinch || !a || !b) return
  const scale = Math.max(1, Math.min(4, pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance))
  setView(scale, (a.x + b.x) / 2 - pinch.center.x - pinch.anchor.x * scale,
    (a.y + b.y) / 2 - pinch.center.y - pinch.anchor.y * scale)
}

const notice = connectionNotice($('connection-notice'))
const retryMedia = mediaRetry($('retry-media-expert'), restartMedia, () => status('画面和声音没接上，请点“重新连接”再试'))
function status(message) { $('expert-status').textContent = message }
// Server messages are short protocol notes; say them the way a person would
const serverText = {
  [ERR.TOO_MANY_ATTEMPTS]: '房间码试错太多次了，请等 10 分钟再加入',
  [ERR.LOGIN_REQUIRED]: '请先登录，再创建房间',
  [END.PHONE_ENDED]: '对方已结束共享',
  [END.ROOM_EXPIRED]: '房间已过期，请创建新房间',
  [ERR.OWNER_ONLY]: '这个房间是在别的设备上创建的，请重新创建房间',
  [ERR.ROLE_TAKEN]: '这个房间已经有人在看画面了',
}
const friendlyServerText = (code, message) => serverText[code] || message
function lobby(title, sub) { $('lobby-title').textContent = title; $('lobby-sub').textContent = sub }
// Before the other side allows sharing this is an ordinary page; once they do, the viewer takes the whole window
function peerStatus(online) {
  document.body.dataset.stage = online ? 'session' : 'lobby'
  if (!online && document.fullscreenElement) document.exitFullscreen().catch(() => {})
  $('peer-status').textContent = online ? '对方已加入' : '等待对方加入'
  $('peer-status').classList.toggle('good', online)
  $('freeze-btn').disabled = !online
  $('clear-expert').disabled = !online
  $('undo-expert').disabled = !online
}
function send(message) { room?.send(message) }
function stopMedia() {
  retryMedia.clear()
  $('audio-status').textContent = '麦克风已关闭'
  mediaEpoch++; approvalEpoch++
  peer?.close(); peer = null; rtcConnected = false
  micStream?.getTracks().forEach(track => track.stop()); micStream = null; micPromise = null
  $('remote-audio').srcObject = null
  $('live-video').srcObject = null
  $('mute-expert').disabled = true
}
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
      $('mute-expert').disabled = false
      $('enable-mic-expert').classList.add('hidden')
      $('audio-status').textContent = '麦克风已开启'
      if (peer) {
        peer.addStream(micStream)
        peer.offer().catch(error => { console.warn(error); status('语音没接上，请稍后再点“开启语音”') })
      }
    } catch {
      if (epoch !== mediaEpoch) return
      $('enable-mic-expert').classList.remove('hidden')
      $('audio-status').textContent = '没能打开麦克风。请在浏览器里允许使用麦克风，再点“开启语音”'
    } finally { if (epoch === mediaEpoch) micPromise = null }
  })()
  return micPromise
}
document.addEventListener('pointerdown', () => {
  const audio = $('remote-audio')
  if (audio.srcObject && audio.paused) audio.play().catch(() => {})
}, {passive: true})

function showConnectedVideo() {
  const video = $('live-video')
  if (!approved || peer?.pc.connectionState !== 'connected' || video.readyState < 2 || !video.videoWidth || !video.srcObject?.getVideoTracks().some(track => track.readyState === 'live')) return false
  rtcConnected = true
  $('relay-frame').classList.add('hidden')
  $('empty-state').classList.add('hidden')
  if (!frozen && !freezeWanted) {
    video.classList.remove('hidden')
    $('video-status').textContent = '实时画面'
    status('已看到对方的画面。需要指位置时，点“暂停画面”')
  }
  return true
}
$('live-video').addEventListener('loadeddata', showConnectedVideo)
$('live-video').addEventListener('playing', showConnectedVideo)

function newPeer() {
  peer?.close()
  retryMedia.begin()
  rtcConnected = false
  const id = mediaId = crypto.randomUUID()
  peer = createPeer(signal => send({type: MSG.SIGNAL, signal, mediaId: id}), (stream, track) => {
    if (track.kind === 'audio') {
      const audio = $('remote-audio')
      audio.srcObject = stream || new MediaStream([track])
      audio.play().catch(() => { $('audio-status').classList.remove('hidden'); $('audio-status').textContent = '声音还没播放，请点一下页面再试' })
    } else if (track.kind === 'video') {
      $('live-video').srcObject = stream || new MediaStream([track])
      $('live-video').play().catch(() => {})
      $('empty-state').classList.add('hidden')
      if (!frozen && !freezeWanted) status('正在接通对方的画面和声音…')
      showConnectedVideo()
    }
  }, connection => {
    retryMedia.connection(connection)
    if (connection === 'connected') {
      if (!showConnectedVideo() && !frozen && !freezeWanted) {
        $('video-status').textContent = '正在等对方的画面'
        status('对方已经连上，正在等画面')
      }
    }
    if (connection === 'failed' || connection === 'disconnected') {
      rtcConnected = false
      if (!frozen) { $('live-video').classList.add('hidden'); $('video-status').textContent = '画面暂时没接上' }
    }
  }, iceServers)
  if (micStream) peer.addStream(micStream)
}

async function restartMedia() {
  if (!approved) return retryMedia.clear()
  const approval = ++approvalEpoch
  status('正在重新连接画面和声音…')
  await acquireMicrophone()
  if (!approved || approval !== approvalEpoch) return
  rtcConnected = false
  $('live-video').srcObject = null
  $('remote-audio').srcObject = null
  showLive()
  newPeer()
  send({type: MSG.MEDIA_READY, mediaId})
}

// Countdown on the invite card, from the time left the server reported (not its clock, which may differ)
let expiryTimer = null
function stopExpiry() { clearInterval(expiryTimer); expiryTimer = null }
function startExpiry(ms) {
  stopExpiry()
  const deadline = Date.now() + ms
  const tick = () => {
    const left = deadline - Date.now()
    if (left <= 0) { stopExpiry(); return inviteExpired() }
    const element = $('invite-expiry')
    element.textContent = `还有 ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')} 失效。`
    element.classList.toggle('soon', left <= 120_000)
  }
  tick()
  expiryTimer = setInterval(tick, 1000)
}
function inviteExpired() {
  $('invite-info').classList.add('hidden')
  $('peer-status').textContent = '邀请已过期'
  lobby('邀请已过期', '这个邀请 15 分钟内没人加入，已经失效。请重新创建房间，再把新链接发给对方。')
  $('create-room').classList.remove('created')
  $('create-room').textContent = '重新创建房间'
  status('邀请已过期，请重新创建房间')
}

async function showInvite(code) {
  $('invite-steps').dataset.step = '2'
  $('invite-link').textContent = '正在生成链接…'
  $('invite-qr').textContent = ''
  try {
    const link = await invitationLink(`/phone.html?room=${code}`)
    if (roomCode !== code) return
    const qr = qrcode(0, 'M')
    qr.addData(link); qr.make()
    $('invite-link').textContent = link
    $('invite-qr').innerHTML = qr.createSvgTag({margin: 0, scalable: true})
  } catch (error) {
    if (roomCode !== code) return
    $('invite-link').textContent = error.message
    $('invite-qr').textContent = '链接准备好后，这里显示二维码'
  }
}

function join(raw, create = false) {
  const code = create ? null : raw.trim().toUpperCase()
  stopExpiry()
  if (!create && !/^[A-Z2-9]{6}$/.test(code)) return status('房间码是 6 位字母或数字，请检查一下')
  const locationParams = new URLSearchParams(location.search)
  const ownerToken = !create
    ? sessionStorage.getItem(`pointhere-expert-${code}`) : null
  if (!create && locationParams.get('own') === '1' && locationParams.get('room') === code && !ownerToken) {
    return status('这个房间是在别的浏览器里创建的，请重新创建房间')
  }
  room?.close(); peer?.close(); peer = null
  peerOnline = false; approved = false; rtcConnected = false; peerStatus(false)
  terminalMessage = null
  notice.clear()
  $('invite-info').classList.add('hidden')
  roomCode = code || ''
  $('session-code').textContent = roomCode
  lobby(create ? '创建房间' : `加入房间 ${code}`, create ? '正在创建房间…' : '正在进入房间…')
  $('create-room').textContent = '创建房间'
  $('create-room').classList.remove('created')
  stopMedia()
  $('mute-expert').disabled = true
  $('mute-expert').textContent = '静音'
  $('enable-mic-expert').classList.remove('hidden')
  $('audio-status').textContent = '点“开启语音”，就能和对方通话'
  if (!create) {
    $('room-input').value = code
    history.replaceState(null, '', `/expert.html?room=${code}${ownerToken ? '&own=1' : ''}`)
  }
  status(create ? '正在创建房间…' : '正在加入房间…')
  const connection = connectRoom('expert', code, async msg => {
    if (room !== connection) return
    try {
      if (msg.type === MSG.JOINED) {
        if (msg.token) sessionStorage.setItem(`pointhere-expert-${msg.room}`, msg.token)
        if (msg.createdBy === 'expert') {
          history.replaceState(null, '', `/expert.html?room=${msg.room}&own=1`)
          roomCode = msg.room
          $('invite-code').textContent = msg.room
          $('session-code').textContent = msg.room
          lobby('邀请对方加入', '让对方用手机扫码，或把链接发过去。对方核对房间码相同后，点“允许共享”。')
          showInvite(msg.room)
          if (typeof msg.expiresIn === 'number') startExpiry(msg.expiresIn)
          $('room-input').value = ''
          $('create-room').classList.add('created')
          document.querySelector('.join-existing').open = false
          $('invite-info').classList.remove('hidden')
          $('create-room').textContent = '重新创建房间'
          status('房间已创建，等待对方加入')
        } else {
          lobby(`加入房间 ${msg.room || roomCode}`, '已进入房间，等待对方在手机上点“允许共享”。')
          status('已进入房间，等待对方允许共享')
        }
      } else if (msg.type === MSG.INVITATION) {
        lobby(`${msg.name || '对方'}邀请你帮忙看看`, '已进入房间，等待对方允许共享画面。')
      } else if (msg.type === MSG.PEER_ARRIVED) {
        $('peer-status').textContent = '对方已打开链接'
        $('invite-steps').dataset.step = '3'
        status('对方已打开链接，等对方在手机上点“允许共享”')
      } else if (msg.type === MSG.APPROVED) {
        stopExpiry()
        notice.recovered()
        const approval = ++approvalEpoch
        approved = true; peerOnline = true; iceServers = msg.iceServers
        showLive()
        peerStatus(true)
        status('对方已同意，正在接通画面和声音…')
        await acquireMicrophone()
        if (!approved || approval !== approvalEpoch) return
        newPeer()
        send({type: MSG.MEDIA_READY, mediaId})
      } else if (msg.type === MSG.MEDIA_RETRY) {
        await restartMedia()
      } else if (msg.type === MSG.REJECTED) {
        terminalMessage = '对方没有同意共享画面'
        stopMedia()
        status(terminalMessage)
        approved = false; peerStatus(false)
      } else if (msg.type === MSG.PEER_LEFT) {
        retryMedia.clear()
        approvalEpoch++
        peerOnline = false; approved = false; rtcConnected = false; peerStatus(false); peer?.close(); peer = null
        $('live-video').srcObject = null; $('video-status').textContent = '还没有画面'
        $('remote-audio').srcObject = null
        $('relay-frame').classList.add('hidden')
        showLive()
        notice.wait(msg.reconnectUntil)
        status('对方暂时断开了，正在等待重新连接')
      } else if (msg.type === MSG.SIGNAL) {
        if (!approved || msg.mediaId !== mediaId) return
        if (!peer) return
        await peer.receive(msg.signal)
      } else if (msg.type === MSG.ENDED) {
        approved = false; peerOnline = false; peerStatus(false)
        stopMedia()
        notice.clear()
        terminalMessage = friendlyServerText(msg.code, msg.reason)
        status(terminalMessage)
      } else if (msg.type === MSG.FROZEN_FRAME) {
        if (!freezeWanted || msg.id !== requestedFreezeId) return
        freezeWanted = false; requestedFreezeId = null
        $('freeze-btn').disabled = false
        frozenId = msg.id; frozen = true
        resetZoom()
        frozenArrows = Array.isArray(msg.arrows) ? msg.arrows : []
        $('freeze-image').src = msg.image
        $('freeze-stage').classList.remove('hidden')
        $('live-video').classList.add('hidden')
        $('relay-frame').classList.add('hidden')
        $('live-btn').disabled = false
        $('freeze-sync').classList.add('hidden')
        $('video-status').textContent = '画面已暂停 · 点一下要指的位置'
        status(msg.trackingReady === false
          ? '画面已暂停，但对方手机还没认准周围环境。请对方对准目标慢慢移动一下，再来标注'
          : tool === 'arrow' ? '点一下放箭头，拖动已有箭头可以调整；请对方先别动手机' : '按住拖动就能画线；请对方先别动手机')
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
            status('画面已更新，刚才那一下没能对准，请在现在的画面上重新点')
          } else {
            if (queuedGesture.type === 'arrow') {
              [queuedGesture.x, queuedGesture.y] = shiftPoint([queuedGesture.x, queuedGesture.y], alignment)
            } else queuedGesture.points = queuedGesture.points.map(point => shiftPoint(point, alignment))
            if (queuedGesture.type === 'arrow'
              ? queuedGesture.x < 0 || queuedGesture.x > 1 || queuedGesture.y < 0 || queuedGesture.y > 1
              : queuedGesture.points.some(([x, y]) => x < 0 || x > 1 || y < 0 || y > 1)) {
              queuedGesture = null
              drawOverlay()
              status('刚才点的位置已经不在画面里了，请重新点')
            } else {
              drawOverlay()
              submitGesture(queuedGesture, frozenId)
            }
          }
        }
        previewFrame = null
      } else if (msg.type === MSG.FREEZE_RESULT) {
        if (msg.id !== requestedFreezeId) return
        showLive()
        status(msg.reason)
      } else if (msg.type === MSG.FALLBACK_FRAME) {
        if (rtcConnected) return
        $('relay-frame').src = msg.image
        $('empty-state').classList.add('hidden')
        if (!frozen) $('video-status').textContent = '网络较慢，画面会卡一些'
        if (!frozen) {
          $('live-video').classList.add('hidden')
          $('relay-frame').classList.remove('hidden')
        }
      } else if (msg.type === MSG.ANNOTATION_RESULT) {
        queuedGesture = null
        drawOverlay()
        if (msg.ok && msg.kind === 'undo') status(`已撤销，画面上还有 ${msg.count} 个标注`)
        else if (msg.ok && msg.kind === 'stroke') status(`线条已画好。${msg.anchored === false ? '这里能参照的细节较少，手机移动后可能会偏。' : '可以继续画。'}`)
        else if (msg.ok && msg.action === 'moved') status(msg.anchored === false ? '箭头已挪好，但这里能参照的细节较少，手机移动后可能会偏。' : '箭头已挪好。请对方移动手机，看看它是否还在原处。')
        else status(msg.ok ? `已放好，画面上共有 ${msg.count} 个标注。${msg.anchored === false ? '这里能参照的细节较少，手机移动后可能会偏。' : '请对方移动手机，看看箭头是否还在原处。'}` : msg.reason)
        if (msg.ok && msg.kind === 'stroke' && frozen) requestFrozenFrame()
        else if (msg.ok) showLive()
      } else if (msg.type === MSG.STATUS) status(msg.message)
      else if (msg.type === MSG.CLEAR) { showLive(); status('对方已清除所有标注') }
      else if (msg.type === MSG.ERROR) {
        if (msg.code === ERR.LOGIN_REQUIRED) return location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`)
        stopMedia()
        terminalMessage = friendlyServerText(msg.code, msg.message)
        if (msg.code === ERR.ROOM_NOT_FOUND) {
          $('peer-status').textContent = '房间已失效'
          $('invite-info').classList.add('hidden')
          lobby('房间已失效', '邀请超过 15 分钟没人加入，或房间已经关闭。请创建新房间。')
          $('create-room').textContent = '创建新房间'
          history.replaceState(null, '', '/expert.html')
          terminalMessage = '这个房间已经失效了。请创建新房间，再把新链接发给对方'
        }
        status(terminalMessage)
      }
    } catch (error) { console.error(error); status('出了点问题，请刷新页面再试') }
  }, (state, details) => {
    if (room !== connection) return
    notice.state(state, details)
    if (state === 'expired') {
      terminalMessage = '没能连回来，请重新创建房间'
      stopMedia()
      status(terminalMessage)
    }
    if (state === 'reconnecting') {
      retryMedia.clear()
      approvalEpoch++
      approved = false; peerOnline = false; peerStatus(false)
      peer?.close(); peer = null
      $('mute-expert').disabled = !micStream
      $('enable-mic-expert').classList.remove('hidden')
      $('audio-status').textContent = '网络断了，接通后会恢复通话'
      $('remote-audio').srcObject = null
      showLive()
      if (!terminalMessage) status('网络断了，正在重新连接…')
    }
  }, ownerToken, create)
  room = connection
  return true
}

function showLive() {
  frozen = false
  resetZoom()
  frozenId = null; freezeWanted = false; requestedFreezeId = null
  $('freeze-btn').disabled = !peerOnline
  frozenArrows = []; gesture = null; queuedGesture = null
  previewFrame = null
  $('freeze-sync').classList.add('hidden')
  $('freeze-stage').classList.add('hidden')
  $('live-video').classList.toggle('hidden', !rtcConnected)
  $('relay-frame').classList.toggle('hidden', rtcConnected)
  $('live-btn').disabled = true
  $('video-status').textContent = rtcConnected ? '实时画面' : '网络较慢，画面会卡一些'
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
  $('video-status').textContent = '画面已暂停 · 正在获取清晰画面…'
  requestAnimationFrame(syncOverlay)
  return true
}

function requestFrozenFrame() {
  resetZoom()
  freezeWanted = true
  frozenId = null
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  requestedFreezeId = id
  $('freeze-btn').disabled = true
  if (frozen) $('freeze-sync').classList.remove('hidden')
  send({type: MSG.FREEZE_REQUEST, id, kind: 'spatial'})
}

function syncOverlay() {
  if (!frozen) return
  const image = $('freeze-image')
  const width = image.clientWidth, height = image.clientHeight
  if (!width || !height) return
  overlay.width = width; overlay.height = height
  setView(view.scale, view.x, view.y)
  if (touches.size >= 2) startPinch()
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
    overlayContext.strokeStyle = markColor
    overlayContext.lineWidth = 3
    overlayContext.stroke()
  }
  const visibleGesture = gesture || queuedGesture
  if (visibleGesture?.type === 'arrow') {
    const x = visibleGesture.x * width, y = visibleGesture.y * height
    overlayContext.fillStyle = markColor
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
    overlayContext.strokeStyle = markColor
    overlayContext.lineWidth = 5
    overlayContext.lineCap = 'round'
    overlayContext.lineJoin = 'round'
    overlayContext.beginPath()
    visibleGesture.points.forEach(([x, y], index) => index ? overlayContext.lineTo(x * width, y * height) : overlayContext.moveTo(x * width, y * height))
    overlayContext.stroke()
  }
}

function pointOnOverlay(event) {
  // The transformed bounding box includes the translation and scale, so these ratios
  // invert the view transform back into the original image's 0–1 space.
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
  if (frozen) status(next === 'arrow' ? '点一下放箭头，拖动已有箭头可以调整' : '按住拖动就能画线')
}

overlay.onpointerdown = event => {
  if (event.pointerType === 'touch') return
  if (!frozen) return
  if (queuedGesture) return status('上一个标注还在处理，请稍等')
  if (!frozenId && !freezeWanted) return status('暂停的画面还没准备好，请再点一次“暂停画面”')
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
  if (event.pointerType === 'touch') return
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
    send({type: MSG.ANNOTATE, id, markerId: completed.markerId, x: completed.x, y: completed.y})
    status(completed.markerId ? '正在挪动箭头…' : '正在放箭头…')
  } else {
    const step = Math.ceil(completed.points.length / 120)
    const points = completed.points.filter((_, index) => index % step === 0)
    if (points.at(-1) !== completed.points.at(-1)) points.push(completed.points.at(-1))
    send({type: MSG.DRAW_STROKE, id, points})
    status('正在把线贴到实物上…')
  }
}

overlay.onpointerup = event => {
  if (event.pointerType === 'touch') return
  if (!gesture) return
  const point = pointOnOverlay(event)
  const completed = gesture
  gesture = null
  completeGesture(completed, point)
}

function completeGesture(completed, point) {
  if (completed.type === 'arrow') {
    Object.assign(completed, point)
  } else {
    const last = completed.points.at(-1)
    if (Math.hypot((point.x - last[0]) * overlay.width, (point.y - last[1]) * overlay.height) >= 2) completed.points.push([point.x, point.y])
    if (completed.points.length < 2) { status('按住拖动才能画线'); drawOverlay(); return }
  }
  if (!frozenId) {
    queuedGesture = completed
    status('已记下位置，清晰画面一到就会自动放上去')
  } else submitGesture(completed, frozenId)
  drawOverlay()
}
overlay.onpointercancel = event => { if (event.pointerType !== 'touch') { gesture = null; drawOverlay() } }
freezeStage.onpointerdown = event => {
  if (event.pointerType !== 'touch' || !frozen) return
  event.preventDefault()
  touches.set(event.pointerId, {x: event.clientX, y: event.clientY})
  freezeStage.setPointerCapture(event.pointerId)
  if (touches.size >= 2) {
    // A second finger cancels the in-progress annotation. The remaining finger
    // stays in navigation mode until every finger has lifted.
    gesture = null; touchAction = null; touchNavigation = true
    startPinch(); drawOverlay()
    return
  }
  if (touchNavigation) return
  if (queuedGesture) return status('上一个标注还在处理，请稍等')
  if (!frozenId && !freezeWanted) return status('暂停的画面还没准备好，请再点一次“暂停画面”')
  const point = pointOnOverlay(event)
  const existing = tool === 'arrow' && frozenArrows.find(arrow => Math.hypot((arrow.x - point.x) * overlay.width, (arrow.y - point.y) * overlay.height) < 32)
  touchAction = {pointerId: event.pointerId, x: event.clientX, y: event.clientY, started: performance.now(), moved: 0, panX: view.x, panY: view.y,
    kind: tool === 'draw' ? 'draw' : existing ? 'arrow-drag' : 'arrow-tap'}
  gesture = tool === 'draw' ? {type: 'draw', points: [[point.x, point.y]]}
    : {type: 'arrow', markerId: existing?.id, x: point.x, y: point.y}
  drawOverlay()
}
freezeStage.onpointermove = event => {
  if (event.pointerType !== 'touch' || !touches.has(event.pointerId)) return
  event.preventDefault()
  touches.set(event.pointerId, {x: event.clientX, y: event.clientY})
  if (touchNavigation) { movePinch(); return }
  if (!touchAction || touchAction.pointerId !== event.pointerId) return
  const dx = event.clientX - touchAction.x, dy = event.clientY - touchAction.y
  touchAction.moved = Math.max(touchAction.moved, Math.hypot(dx, dy))
  if (touchAction.kind === 'arrow-tap' && touchAction.moved >= 8) {
    gesture = null
    if (view.scale > 1) setView(view.scale, touchAction.panX + dx, touchAction.panY + dy)
  } else if (gesture) {
    const point = pointOnOverlay(event)
    if (gesture.type === 'arrow') Object.assign(gesture, point)
    else {
      const last = gesture.points.at(-1)
      if (Math.hypot((point.x - last[0]) * overlay.width, (point.y - last[1]) * overlay.height) >= 5) gesture.points.push([point.x, point.y])
    }
  }
  drawOverlay()
}
function finishTouch(event, canceled = false) {
  if (event.pointerType !== 'touch' || !touches.has(event.pointerId)) return
  event.preventDefault()
  touches.delete(event.pointerId)
  const action = touchAction, completed = gesture
  const moved = action ? Math.max(action.moved, Math.hypot(event.clientX - action.x, event.clientY - action.y)) : Infinity
  if (!canceled && !touchNavigation && action?.pointerId === event.pointerId && completed &&
    (action.kind !== 'arrow-tap' || (moved < 8 && performance.now() - action.started < 300))) {
    gesture = null
    completeGesture(completed, pointOnOverlay(event))
  }
  gesture = null; touchAction = null
  if (!touches.size) { touchNavigation = false; pinch = null }
  else { touchNavigation = true; pinch = null; startPinch() }
  drawOverlay()
}
freezeStage.onpointerup = event => finishTouch(event)
freezeStage.onpointercancel = event => finishTouch(event, true)
freezeStage.onlostpointercapture = event => finishTouch(event, true)
$('reset-zoom').onclick = () => { resetZoom(); drawOverlay(); status('画面已还原，可以继续标注') }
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
$('undo-expert').onclick = () => { send({type: MSG.UNDO}); showLive(); status('正在撤销…') }

$('join-btn').onclick = () => { if (join($('room-input').value)) acquireMicrophone() }
$('create-room').onclick = () => { join('', true); acquireMicrophone() }
$('enable-mic-expert').onclick = acquireMicrophone
$('create-room').disabled = false
$('join-btn').disabled = false
$('enable-mic-expert').disabled = false
$('copy-phone-link').onclick = async () => {
  const code = $('invite-code').textContent
  let link
  try { link = await invitationLink(`/phone.html?room=${code}`) }
  catch (error) { return status(error.message) }
  try { await navigator.clipboard.writeText(link); status('链接已复制，发给对方，让对方用手机打开') }
  catch { status(`没能自动复制，请把这个链接发给对方：${link}`) }
}
$('room-input').onkeydown = event => { if (event.key === 'Enter') join($('room-input').value) }
$('freeze-btn').onclick = () => {
  if (!peerOnline) return
  showLive()
  const previewReady = showInstantPreview()
  requestFrozenFrame()
  status(previewReady ? '画面已暂停，正在获取清晰画面…' : '正在获取现场画面…')
}
$('live-btn').onclick = () => { showLive(); status('已返回实时画面') }
$('clear-expert').onclick = () => { send({type: MSG.CLEAR}); showLive(); status('正在清除所有标注…') }

// The picture on screen right now: the frozen frame, the WebRTC video or the low-rate relay frame
function visibleSource() {
  const image = $('freeze-image'), video = $('live-video'), relay = $('relay-frame')
  if (!$('freeze-stage').classList.contains('hidden') && image.naturalWidth) return image
  if (!video.classList.contains('hidden') && video.videoWidth) return video
  if (!relay.classList.contains('hidden') && relay.naturalWidth) return relay
  return null
}
const sourceSize = source => [source.videoWidth || source.naturalWidth, source.videoHeight || source.naturalHeight]

// Side fill: a tiny copy of the picture, scaled to cover the window; CSS enlarges, blurs and dims it
const ambient = $('ambient'), ambientContext = ambient.getContext('2d')
setInterval(() => {
  if (document.body.dataset.stage !== 'session') return
  const source = visibleSource()
  ambient.classList.toggle('on', !!source)
  if (!source) return
  const width = 64, height = Math.max(1, Math.round(64 * innerHeight / innerWidth))
  if (ambient.width !== width || ambient.height !== height) { ambient.width = width; ambient.height = height }
  const [sourceWidth, sourceHeight] = sourceSize(source)
  const rect = coverRect(sourceWidth, sourceHeight, width, height)
  try { ambientContext.drawImage(source, rect.x, rect.y, rect.w, rect.h) } catch {}
}, 120)

// Glass tone from what sits under each panel: the dimmed side fill, with the sharp picture on top
watchGlassTone((context, width, height) => {
  if (document.body.dataset.stage !== 'session') return false
  const source = visibleSource()
  if (!source) return
  context.drawImage(ambient, 0, 0, width, height)
  context.fillStyle = 'rgba(0, 0, 0, 0.28)'
  context.fillRect(0, 0, width, height)
  const box = source.getBoundingClientRect()
  const [sourceWidth, sourceHeight] = sourceSize(source)
  const shown = source === $('freeze-image') ? {x: 0, y: 0, w: box.width, h: box.height} : containRect(sourceWidth, sourceHeight, box.width, box.height)
  const kx = width / innerWidth, ky = height / innerHeight
  context.drawImage(source, (box.left + shown.x) * kx, (box.top + shown.y) * ky, shown.w * kx, shown.h * ky)
}, () => document.querySelectorAll('.viewer .glass, .status-bar, .connection-notice'))

const fullscreenButton = $('fullscreen-btn')
if (!document.fullscreenEnabled) fullscreenButton.classList.add('hidden')
fullscreenButton.onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  else document.documentElement.requestFullscreen().catch(() => status('浏览器没有允许全屏，可以按 F11'))
}
document.addEventListener('fullscreenchange', () => { fullscreenButton.textContent = document.fullscreenElement ? '退出全屏' : '全屏' })

if (params.has('room')) join(params.get('room') || '')
else if (params.get('create') === '1') join('', true)
