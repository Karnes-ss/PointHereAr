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
        shared.lobby('Invite someone', 'Send the link or QR code. They choose whether to share their camera or just watch. Camera sharing starts only after they allow it.')
        shared.showInvite(msg.room)
        if (typeof msg.expiresIn === 'number') shared.startExpiry(msg.expiresIn)
        shared.$('room-input').value = ''
        shared.$('create-room').classList.add('created')
        document.querySelector('.join-existing').open = false
        shared.$('invite-info').classList.remove('hidden')
        shared.$('create-room').textContent = 'Create a new room'
        shared.status('Room created. Waiting for them to join')
      } else {
        shared.lobby(`Join room ${msg.room || shared.roomCode}`, 'In the room. Waiting for them to tap “Allow sharing” on their phone.')
        shared.status('In the room. Waiting for them to allow sharing')
      }
    } else if (msg.type === MSG.INVITATION) {
      shared.lobby(`${msg.name || 'Someone'} invited you to take a look`, 'In the room. Waiting for them to share their camera.')
    } else if (msg.type === MSG.PEER_ARRIVED) {
      shared.$('peer-status').textContent = 'They opened the link'
      shared.$('invite-steps').dataset.step = '3'
      shared.status('They opened the link. Waiting for them to tap “Allow sharing”')
    } else if (msg.type === MSG.APPROVED) {
      shared.stopExpiry()
      shared.activated = true
      shared.updateInviteButtons()
      shared.notice.recovered()
      const approval = ++shared.approvalEpoch
      shared.approved = true; shared.peerOnline = true; shared.iceServers = msg.iceServers
      shared.showLive()
      shared.peerStatus(true)
      shared.status('Allowed. Connecting video and sound…')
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
      shared.status(`${msg.name} is annotating. Please wait`)
    } else if (msg.type === MSG.VIEWER_SIGNAL) {
      await shared.receiveVoiceSignal(msg)
    } else if (msg.type === MSG.MEDIA_RETRY) {
      await shared.restartMedia()
    } else if (msg.type === MSG.REJECTED) {
      shared.terminalMessage = 'They declined to share their camera'
      shared.stopMedia()
      shared.status(shared.terminalMessage)
      shared.approved = false; shared.peerStatus(false)
    } else if (msg.type === MSG.PEER_LEFT) {
      shared.retryMedia.clear()
      shared.releaseAnnotation()
      shared.annotationLock = null; shared.updateLockControls()
      shared.approvalEpoch++
      shared.peerOnline = false; shared.approved = false; shared.rtcConnected = false; shared.peerStatus(false); shared.peer?.close(); shared.peer = null
      shared.$('live-video').srcObject = null; shared.$('video-status').textContent = 'No video yet'
      shared.$('remote-audio').srcObject = null
      shared.$('relay-frame').classList.add('hidden')
      shared.showLive()
      shared.notice.wait(msg.reconnectUntil, 'They disconnected. Waiting for them to come back…', 'They didn’t come back. The room has ended')
      shared.status('They disconnected. Waiting for them to reconnect')
    } else if (msg.type === MSG.SIGNAL) {
      if (!shared.approved || msg.mediaId !== shared.mediaId) return
      if (!shared.peer) return
      await shared.peer.receive(msg.signal)
    } else if (msg.type === MSG.ENDED) {
      shared.approved = false; shared.peerOnline = false; shared.peerStatus(false)
      shared.stopMedia()
      shared.notice.clear()
      shared.terminalMessage = msg.code === END.OWNER_ENDED && shared.isCreator ? 'You ended the room' : shared.friendlyServerText(msg.code, msg.reason)
      shared.stopExpiry()
      shared.$('invite-info').classList.add('hidden')
      shared.$('create-room').classList.remove('created')
      shared.$('create-room').textContent = 'Create a new room'
      shared.lobby('Room ended', 'Create a new room to start another session.')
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
    else if (msg.type === MSG.CLEAR) { shared.showLive(); shared.status('They cleared all annotations') }
    else if (msg.type === MSG.ERROR) {
      if (msg.code === ERR.LOGIN_REQUIRED) return location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`)
      shared.stopMedia()
      shared.terminalMessage = shared.friendlyServerText(msg.code, msg.message)
      if (msg.code === ERR.ROOM_NOT_FOUND) {
        shared.$('peer-status').textContent = 'Room no longer available'
        shared.$('invite-info').classList.add('hidden')
        shared.lobby('Room no longer available', 'No one joined within 15 minutes, or the room was closed. Please create a new room.')
        shared.$('create-room').textContent = 'Create a new room'
        history.replaceState(null, '', '/expert.html')
        shared.terminalMessage = 'This room is no longer available. Create a new room and send the new link'
      }
      if (msg.code === ERR.ROOM_LIMIT) {
        // The server's count follows MAX_ROOMS_PER_USER; keep it and point at the list below
        shared.terminalMessage = `${msg.message.split('. ')[0]}. End one you no longer need under “My rooms” below, then create a new room`
        shared.loadMyRooms()
      }
      shared.status(shared.terminalMessage)
    }
  } catch (error) { console.error(error); shared.status('Something went wrong. Please refresh the page') }
}

function handleRoomState(connection, state, details) {
  if (shared.room !== connection) return
  shared.notice.state(state, details)
  if (state === 'expired') {
    shared.terminalMessage = 'Couldn’t reconnect. Please create a new room'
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
    shared.$('audio-status').textContent = 'Connection lost. The call resumes once you’re back'
    shared.$('remote-audio').srcObject = null
    shared.showLive()
    if (!shared.terminalMessage) shared.status('Connection lost. Reconnecting…')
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
  [ERR.TOO_MANY_ATTEMPTS]: 'Too many wrong room codes. Please wait 10 minutes',
  [ERR.LOGIN_REQUIRED]: 'Please sign in to create a room',
  [END.PHONE_ENDED]: 'They ended sharing',
  [END.ROOM_EXPIRED]: 'The room expired. Please create a new room',
  [ERR.OWNER_ONLY]: 'This room was created on another device. Please create a new room',
  [ERR.ROOM_FULL]: 'This room is full',
  [END.REMOVED]: 'You were removed from the room',
  [END.OWNER_ENDED]: 'The host ended the room',
}
shared.friendlyServerText = (code, message) => shared.serverText[code] || message

shared.bindExpertMedia()
shared.bindVoicePlayback()
shared.bindExpertZoom()
shared.bindExpertOverlay()
shared.bindExpertLobby()
shared.bindExpertViewer()

// Guests name themselves once so the people in the room can tell who joined; this browser remembers it.
const guestNameKey = 'pointhere-guest-name'
function rememberedName() { try { return localStorage.getItem(guestNameKey) || '' } catch { return '' } }
function askGuestName(code) {
  const form = shared.$('guest-name-form')
  shared.lobby(`Join room ${code}`, 'Enter your name so everyone in the room knows who joined.')
  shared.status('Enter your name to join')
  document.body.dataset.naming = '1'
  form.classList.remove('hidden')
  shared.$('guest-name').focus()
  form.onsubmit = event => {
    event.preventDefault()
    shared.guestName = shared.$('guest-name').value.trim()
    try { if (shared.guestName) localStorage.setItem(guestNameKey, shared.guestName) } catch {}
    form.classList.add('hidden')
    delete document.body.dataset.naming
    shared.join(code)
  }
}

if (shared.params.has('room')) {
  const code = (shared.params.get('room') || '').trim().toUpperCase()
  const guest = document.body.dataset.guest === '1'
  shared.guestName = guest ? rememberedName() : ''
  if (guest && !shared.guestName && /^[A-Z2-9]{6}$/.test(code) && !sessionStorage.getItem(`pointhere-expert-${code}`)) askGuestName(code)
  else shared.join(code)
} else if (shared.params.get('create') === '1') shared.join('', true)
