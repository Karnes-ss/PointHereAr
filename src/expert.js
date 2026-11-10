import {MSG, ERR, END} from './protocol.js'
import {connectionNotice} from './room.js'
import {createExpertZoom} from './expert/zoom.js'
import {createExpertLobby} from './expert/lobby.js'
import {createExpertMedia} from './expert/media.js'
import {createExpertFreeze} from './expert/freeze.js'
import {createExpertOverlay} from './expert/overlay.js'
import {createExpertViewer} from './expert/viewer.js'
import {createExpertMembers} from './expert/members.js'
import {createExpertVoice} from './expert/voice.js'

const shared = {}
shared.$ = id => document.getElementById(id)

function status(message) { shared.$('expert-status').textContent = message }

function send(message) { shared.room?.send(message) }

async function handleRoomMessage(connection, msg) {
  if (shared.room !== connection) return
  try {
    if (msg.type === MSG.JOINED) {
      if (msg.token) sessionStorage.setItem(`pointhere-expert-${msg.room}`, msg.token)
      shared.participantId = msg.participantId
      shared.isCreator = msg.isCreator === true
      shared.updateLockControls()
      if (shared.isCreator) shared.loadMyRooms()
      if (msg.createdBy === 'expert' && shared.isCreator) {
        history.replaceState(null, '', `/expert.html?room=${msg.room}&own=1`)
        shared.roomCode = msg.room
        shared.$('invite-code').textContent = msg.room
        shared.$('session-code').textContent = msg.room
        shared.lobby('邀请对方加入', '让对方用手机扫码，或把链接发过去。对方核对房间码相同后，点“允许共享”。')
        shared.showInvite(msg.room)
        if (typeof msg.expiresIn === 'number') shared.startExpiry(msg.expiresIn)
        shared.$('room-input').value = ''
        shared.$('create-room').classList.add('created')
        document.querySelector('.join-existing').open = false
        shared.$('invite-info').classList.remove('hidden')
        shared.$('create-room').textContent = '重新创建房间'
        shared.status('房间已创建，等待对方加入')
      } else {
        shared.lobby(`加入房间 ${msg.room || shared.roomCode}`, '已进入房间，等待对方在手机上点“允许共享”。')
        shared.status('已进入房间，等待对方允许共享')
      }
    } else if (msg.type === MSG.INVITATION) {
      shared.lobby(`${msg.name || '对方'}邀请你帮忙看看`, '已进入房间，等待对方允许共享画面。')
    } else if (msg.type === MSG.PEER_ARRIVED) {
      shared.$('peer-status').textContent = '对方已打开链接'
      shared.$('invite-steps').dataset.step = '3'
      shared.status('对方已打开链接，等对方在手机上点“允许共享”')
    } else if (msg.type === MSG.APPROVED) {
      shared.stopExpiry()
      shared.activated = true
      shared.updateInviteButtons()
      shared.notice.recovered()
      const approval = ++shared.approvalEpoch
      shared.approved = true; shared.peerOnline = true; shared.iceServers = msg.iceServers
      shared.showLive()
      shared.peerStatus(true)
      shared.status('对方已同意，正在接通画面和声音…')
      await shared.acquireMicrophone()
      if (!shared.approved || approval !== shared.approvalEpoch) return
      shared.newPeer()
      shared.send({type: MSG.MEDIA_READY, mediaId: shared.mediaId})
    } else if (msg.type === MSG.PARTICIPANTS) {
      shared.updateParticipants(msg.participants)
    } else if (msg.type === MSG.ANNOTATION_LOCK) {
      shared.updateAnnotationLock(msg)
    } else if (msg.type === MSG.ANNOTATION_BUSY) {
      shared.updateAnnotationLock(msg)
      shared.showLive()
      shared.status(`${msg.name}正在标注，请稍等`)
    } else if (msg.type === MSG.VIEWER_SIGNAL) {
      await shared.receiveVoiceSignal(msg)
    } else if (msg.type === MSG.MEDIA_RETRY) {
      await shared.restartMedia()
    } else if (msg.type === MSG.REJECTED) {
      shared.terminalMessage = '对方没有同意共享画面'
      shared.stopMedia()
      shared.status(shared.terminalMessage)
      shared.approved = false; shared.peerStatus(false)
    } else if (msg.type === MSG.PEER_LEFT) {
      shared.retryMedia.clear()
      shared.releaseAnnotation()
      shared.annotationLock = null; shared.updateLockControls()
      shared.approvalEpoch++
      shared.peerOnline = false; shared.approved = false; shared.rtcConnected = false; shared.peerStatus(false); shared.peer?.close(); shared.peer = null
      shared.$('live-video').srcObject = null; shared.$('video-status').textContent = '还没有画面'
      shared.$('remote-audio').srcObject = null
      shared.$('relay-frame').classList.add('hidden')
      shared.showLive()
      shared.notice.wait(msg.reconnectUntil, '对方暂时断开了，正在等对方回来…', '对方没有回来，房间已结束')
      shared.status('对方暂时断开了，正在等待重新连接')
    } else if (msg.type === MSG.SIGNAL) {
      if (!shared.approved || msg.mediaId !== shared.mediaId) return
      if (!shared.peer) return
      await shared.peer.receive(msg.signal)
    } else if (msg.type === MSG.ENDED) {
      shared.approved = false; shared.peerOnline = false; shared.peerStatus(false)
      shared.stopMedia()
      shared.notice.clear()
      shared.terminalMessage = msg.code === END.OWNER_ENDED && shared.isCreator ? '你已结束房间' : shared.friendlyServerText(msg.code, msg.reason)
      shared.status(shared.terminalMessage)
      shared.loadMyRooms()
    } else if (msg.type === MSG.FROZEN_FRAME) {
      await shared.receiveFrozenFrame(msg)
    } else if (msg.type === MSG.FREEZE_RESULT) {
      if (msg.id !== shared.requestedFreezeId) return
      shared.showLive()
      shared.status(msg.reason)
    } else if (msg.type === MSG.FALLBACK_FRAME) {
      shared.receiveFallbackFrame(msg)
    } else if (msg.type === MSG.ANNOTATION_RESULT) {
      shared.receiveAnnotationResult(msg)
    } else if (msg.type === MSG.STATUS) shared.status(msg.message)
    else if (msg.type === MSG.CLEAR) { shared.showLive(); shared.status('对方已清除所有标注') }
    else if (msg.type === MSG.ERROR) {
      if (msg.code === ERR.LOGIN_REQUIRED) return location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`)
      shared.stopMedia()
      shared.terminalMessage = shared.friendlyServerText(msg.code, msg.message)
      if (msg.code === ERR.ROOM_NOT_FOUND) {
        shared.$('peer-status').textContent = '房间已失效'
        shared.$('invite-info').classList.add('hidden')
        shared.lobby('房间已失效', '邀请超过 15 分钟没人加入，或房间已经关闭。请创建新房间。')
        shared.$('create-room').textContent = '创建新房间'
        history.replaceState(null, '', '/expert.html')
        shared.terminalMessage = '这个房间已经失效了。请创建新房间，再把新链接发给对方'
      }
      if (msg.code === ERR.ROOM_LIMIT) {
        // The server's count follows MAX_ROOMS_PER_USER; keep it and point at the list below
        shared.terminalMessage = `${msg.message.split('，')[0]}。可以在下面“我开的房间”里结束不用的，再创建新房间`
        shared.loadMyRooms()
      }
      shared.status(shared.terminalMessage)
    }
  } catch (error) { console.error(error); shared.status('出了点问题，请刷新页面再试') }
}

function handleRoomState(connection, state, details) {
  if (shared.room !== connection) return
  shared.notice.state(state, details)
  if (state === 'expired') {
    shared.terminalMessage = '没能连回来，请重新创建房间'
    shared.stopMedia()
    shared.status(shared.terminalMessage)
  }
  if (state === 'reconnecting') {
    shared.retryMedia.clear()
    shared.stopVoicePeers()
    shared.participants = []; shared.annotationLock = null
    shared.releasePending = false
    shared.approvalEpoch++
    shared.approved = false; shared.peerOnline = false; shared.peerStatus(false)
    shared.peer?.close(); shared.peer = null
    shared.$('mute-expert').disabled = !shared.micStream
    shared.$('enable-mic-expert').classList.remove('hidden')
    shared.$('audio-status').textContent = '网络断了，接通后会恢复通话'
    shared.$('remote-audio').srcObject = null
    shared.showLive()
    if (!shared.terminalMessage) shared.status('网络断了，正在重新连接…')
  }
}

Object.assign(shared, {status, send, handleRoomMessage, handleRoomState})
Object.assign(shared, createExpertZoom(shared))
Object.assign(shared, createExpertLobby(shared))
Object.assign(shared, createExpertMedia(shared))
Object.assign(shared, createExpertFreeze(shared))
Object.assign(shared, createExpertOverlay(shared))
Object.assign(shared, createExpertViewer(shared))
Object.assign(shared, createExpertMembers(shared))
Object.assign(shared, createExpertVoice(shared))

shared.markColor = '#2f5cff'
shared.params = new URLSearchParams(location.search)
shared.room = undefined

shared.peerOnline = false
shared.approved = false
shared.iceServers = undefined

shared.terminalMessage = null

shared.notice = connectionNotice(shared.$('connection-notice'))

shared.serverText = {
  [ERR.TOO_MANY_ATTEMPTS]: '房间码试错太多次了，请等 10 分钟再加入',
  [ERR.LOGIN_REQUIRED]: '请先登录，再创建房间',
  [END.PHONE_ENDED]: '对方已结束共享',
  [END.ROOM_EXPIRED]: '房间已过期，请创建新房间',
  [ERR.OWNER_ONLY]: '这个房间是在别的设备上创建的，请重新创建房间',
  [ERR.ROOM_FULL]: '这个房间人数已满',
  [END.REMOVED]: '你已被对方移出房间',
  [END.OWNER_ENDED]: '发起者已结束房间',
}
shared.friendlyServerText = (code, message) => shared.serverText[code] || message

shared.bindExpertMedia()
shared.bindVoicePlayback()
shared.bindExpertZoom()
shared.bindExpertOverlay()
shared.bindExpertLobby()
shared.bindExpertViewer()

if (shared.params.has('room')) shared.join(shared.params.get('room') || '')
else if (shared.params.get('create') === '1') shared.join('', true)
