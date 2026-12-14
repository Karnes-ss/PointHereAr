import {MSG, ERR} from './protocol.js'
import * as THREE from 'three'
import {connectRoom, connectionNotice} from './room.js'
import {createPhoneMedia} from './phone/media.js'
import {createPhoneUi} from './phone/ui.js'
import {createPhoneCamera} from './phone/camera.js'
import {createPhoneFreeze} from './phone/freeze.js'
import {createPhoneMarkers} from './phone/markers.js'
import {createPhoneSpatial} from './phone/spatial.js'

const shared = {}
shared.$ = id => document.getElementById(id)

function send(message) { shared.room?.send(message) }

Object.assign(shared, {send})
const markerContext = {getScene: () => shared.scene, getCamera: () => shared.camera,
  getMode: () => shared.mode, getTracking: () => shared.tracking, sendResult: message => shared.send(message)}
Object.assign(shared, createPhoneMedia(shared))
Object.assign(shared, createPhoneUi(shared))
Object.assign(shared, createPhoneCamera(shared))
Object.assign(shared, createPhoneFreeze(shared, markerContext))
Object.assign(shared, createPhoneMarkers(shared, markerContext))
Object.assign(shared, createPhoneSpatial(shared, markerContext))

shared.markColor = 0x2f5cff
shared.markCss = '#2f5cff'

shared.params = new URLSearchParams(location.search)
shared.forceRelay = shared.params.get('relay') === '1'
shared.simulationEnabled = shared.params.get('simulate') === '1'
shared.requestedCode = shared.params.get('room')
shared.resumeCode = shared.requestedCode === null ? null
  : /^[A-Z2-9]{6}$/.test(shared.requestedCode.toUpperCase()) ? shared.requestedCode.toUpperCase() : 'INVALID'
shared.resumeToken = shared.resumeCode && sessionStorage.getItem(`pointhere-room-${shared.resumeCode}`)
shared.code = ''

shared.roomCreator = 'phone'
shared.room = undefined
shared.peerOnline = false
shared.approved = false
shared.iceServers = undefined

shared.terminalMessage = null

shared.notice = connectionNotice(shared.$('connection-notice'))

// The AR SDK expects Three.js here; application state stays in the shared object.
window.THREE = THREE
if (shared.simulationEnabled) shared.simScene.src = '/sim-scene.jpg'
shared.bindPhoneMedia()
const openRoom = () => {
  shared.status(shared.resumeCode ? 'Joining the room…' : 'Creating room…')
  shared.room = connectRoom('phone', shared.resumeCode, async msg => {
  try {
    if (msg.type === MSG.JOINED) {
      shared.code = msg.room
      shared.roomCreator = msg.createdBy === 'expert' ? 'expert' : 'phone'
      sessionStorage.setItem(`pointhere-room-${shared.code}`, msg.token)
      history.replaceState(null, '', `/phone.html?room=${shared.code}${shared.forceRelay ? '&relay=1' : ''}${shared.simulationEnabled ? '&simulate=1' : ''}`)
      shared.$('room-code').textContent = shared.code
      shared.$('end-phone').disabled = false
      shared.consented = false
      shared.$('ask-each').checked = msg.askEach === true
      shared.$('copy-link').classList.toggle('hidden', shared.roomCreator === 'expert')
      shared.$('copy-link').disabled = shared.roomCreator === 'expert'
      if (shared.roomCreator === 'expert' && !shared.simulationEnabled) shared.$('startup').classList.add('hidden')
      shared.status(shared.roomCreator === 'expert' ? 'Joined the room. Choose whether to share your camera' : 'Room created. Send the link to whoever will help')
    } else if (msg.type === MSG.JOIN_REQUEST) {
      shared.showJoinRequest(msg)
    } else if (msg.type === MSG.APPROVED) {
      shared.notice.recovered()
      shared.consented = true
      shared.approveViewer(msg)
      shared.finishJoinRequest(msg.participantId)
      shared.$('camera-off').classList.add('hidden')
      if (msg.auto) shared.joinedToast(msg.name)
      // A reloaded page lets viewers back in without asking, but the camera only starts on a tap
      if ((msg.resumed || msg.auto) && !shared.running) {
        shared.$('startup').classList.remove('hidden')
        shared.status('They’re still in the room. Tap “Open camera” to keep sharing')
      } else if (!msg.auto) shared.status('Allowed. Connecting video and sound…')
    } else if (msg.type === MSG.MEDIA_READY) {
      shared.readyViewer(msg)
    } else if (msg.type === MSG.PEER_LEFT) {
      shared.resetConnection(msg.from)
      shared.finishJoinRequest(msg.from)
      shared.status(msg.left ? 'A viewer left. The room is still open' : 'A viewer stepped away. The room is still open')
    } else if (msg.type === MSG.SIGNAL) {
      await shared.receiveSignal(msg)
    } else if (msg.type === MSG.PARTICIPANTS) {
      shared.updateParticipants(msg.participants)
    } else if (msg.type === MSG.ANNOTATION_LOCK) {
      shared.updateLock(msg)
    } else if (msg.type === MSG.RELEASE_ANNOTATION) {
      shared.discardFreeze(msg.from)
    } else if (msg.type === MSG.FREEZE_REQUEST) {
      shared.requestFreeze(msg)
    } else if (msg.type === MSG.ANNOTATE || msg.type === MSG.DRAW_STROKE) {
      shared.handleAnnotation(msg)
    } else if (msg.type === MSG.UNDO) {
      shared.undo(msg.from)
    } else if (msg.type === MSG.CLEAR) {
      shared.clearMarkers()
      shared.send({type: MSG.CLEAR})
      shared.status('Annotations cleared')
    } else if (msg.type === MSG.ENDED) {
      shared.terminalMessage = shared.friendlyServerText(msg.code, msg.reason)
      shared.notice.clear()
      shared.stopMedia()
      shared.status(shared.terminalMessage)
    } else if (msg.type === MSG.ERROR) {
      shared.stopMedia()
      shared.terminalMessage = msg.code === ERR.ROOM_NOT_FOUND
        ? 'This link no longer works. Ask them for a new one'
        : shared.friendlyServerText(msg.code, msg.message)
      if (msg.code === ERR.ROOM_LIMIT) {
        shared.$('startup').classList.add('hidden')
        shared.$('manage-rooms').classList.remove('hidden')
      }
      if (msg.code === ERR.ROOM_NOT_FOUND) {
        shared.$('room-code').textContent = 'Expired'
        shared.$('start-ar').disabled = true
        shared.$('start-ar').textContent = 'Invite expired'
        shared.$('start-sim').disabled = true
        shared.$('approve-join').disabled = true
      }
      if ([ERR.ROLE_TAKEN, ERR.OWNER_ONLY].includes(msg.code) && shared.resumeCode) {
        suggestWatchingRoom()
        cameraChecked.then(suggestWatchingRoom)
      }
      shared.status(shared.terminalMessage)
    }
  } catch (error) { console.error(error); shared.status('Something went wrong. Please refresh the page') }
}, (state, details) => {
  shared.notice.state(state, details)
  if (state === 'reconnecting') { shared.resetConnection(); shared.status('Connection lost. Reconnecting…') }
  if (state === 'expired') {
    shared.terminalMessage = 'Couldn’t reconnect. Please create a new room'
    shared.stopMedia(); shared.status(shared.terminalMessage)
  }
}, shared.resumeToken) }

function suggestWatchingRoom() {
  shared.$('startup').classList.remove('hidden')
  shared.$('start-ar').textContent = 'Watch this room instead'
  shared.$('start-ar').disabled = false
  shared.$('start-ar').onclick = () => { location.href = `/expert.html?room=${shared.resumeCode}` }
  shared.status(shared.terminalMessage)
}
// A computer that cannot open the AR camera would only hold a useless room against the account's
// limit, so a new room waits for the camera check and computers are sent to the computer flow.
function suggestComputerRoom() {
  shared.$('room-code').textContent = 'Not created'
  shared.$('start-ar').textContent = 'Create a room on a computer'
  shared.$('start-ar').disabled = false
  shared.$('start-ar').onclick = () => { location.href = '/expert.html?create=1' }
  shared.status('This device can’t open the AR camera, so no room was created. On a computer, choose “Create a room on a computer” and join by scanning with a phone')
}
shared.bindPhoneCamera()
shared.bindPhoneUi()
const cameraChecked = shared.prepareAR()
if (shared.resumeCode || shared.simulationEnabled) openRoom()
else cameraChecked.then(() => {
  if (shared.arReady) openRoom()
  else if (!shared.arCompatible) suggestComputerRoom()
  else shared.$('room-code').textContent = 'Not created'
})
