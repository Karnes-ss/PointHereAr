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
shared.simScene.src = '/sim-scene.jpg'
shared.bindPhoneMedia()
const openRoom = () => { shared.room = connectRoom('phone', shared.resumeCode, async msg => {
  try {
    if (msg.type === MSG.JOINED) {
      shared.code = msg.room
      shared.roomCreator = msg.createdBy === 'expert' ? 'expert' : 'phone'
      sessionStorage.setItem(`pointhere-room-${shared.code}`, msg.token)
      history.replaceState(null, '', `/phone.html?room=${shared.code}${shared.forceRelay ? '&relay=1' : ''}${shared.simulationEnabled ? '&simulate=1' : ''}`)
      shared.$('room-code').textContent = shared.code
      shared.$('copy-link').classList.toggle('hidden', shared.roomCreator === 'expert')
      shared.$('copy-link').disabled = shared.roomCreator === 'expert'
      if (shared.roomCreator === 'expert' && !shared.simulationEnabled) shared.$('startup').classList.add('hidden')
      shared.status(shared.roomCreator === 'expert' ? '已加入房间，请确认是否共享画面' : '房间已创建，把链接发给要帮你看画面的人')
    } else if (msg.type === MSG.JOIN_REQUEST) {
      shared.showJoinRequest(msg)
    } else if (msg.type === MSG.APPROVED) {
      shared.notice.recovered()
      shared.approveViewer(msg)
      shared.finishJoinRequest(msg.participantId)
      shared.$('camera-off').classList.add('hidden')
      // A reloaded page is let back in without asking, but the camera only starts on a tap
      if (msg.resumed && !shared.running) {
        shared.$('startup').classList.remove('hidden')
        shared.status('对方还在房间里，点“打开相机”继续共享画面')
      } else shared.status('已同意，正在接通画面和声音…')
    } else if (msg.type === MSG.MEDIA_READY) {
      shared.readyViewer(msg)
    } else if (msg.type === MSG.PEER_LEFT) {
      shared.resetConnection(msg.from)
      shared.finishJoinRequest(msg.from)
      shared.status(msg.left ? '有观看者离开了，房间仍可使用' : '有观看者暂时离开了，房间仍可使用')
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
      shared.status('标注已清除')
    } else if (msg.type === MSG.ENDED) {
      shared.terminalMessage = shared.friendlyServerText(msg.code, msg.reason)
      shared.notice.clear()
      shared.stopMedia()
      shared.status(shared.terminalMessage)
    } else if (msg.type === MSG.ERROR) {
      shared.stopMedia()
      shared.terminalMessage = msg.code === ERR.ROOM_NOT_FOUND
        ? '这个链接已经失效了，请让对方重新发一个'
        : shared.friendlyServerText(msg.code, msg.message)
      if (msg.code === ERR.ROOM_NOT_FOUND) {
        shared.$('room-code').textContent = '已失效'
        shared.$('start-ar').disabled = true
        shared.$('start-ar').textContent = '邀请已失效'
        shared.$('start-sim').disabled = true
        shared.$('approve-join').disabled = true
      }
      shared.status(shared.terminalMessage)
    }
  } catch (error) { console.error(error); shared.status('出了点问题，请刷新页面再试') }
}, (state, details) => {
  shared.notice.state(state, details)
  if (state === 'reconnecting') { shared.resetConnection(); shared.status('网络断了，正在重新连接…') }
  if (state === 'expired') {
    shared.terminalMessage = '没能连回来，请重新创建房间'
    shared.stopMedia(); shared.status(shared.terminalMessage)
  }
}, shared.resumeToken) }

// A computer that cannot open the AR camera would only hold a useless room against the account's
// limit, so a new room waits for the camera check and computers are sent to the computer flow.
function suggestComputerRoom() {
  shared.$('room-code').textContent = '未创建'
  shared.$('start-ar').textContent = '在电脑上创建房间'
  shared.$('start-ar').disabled = false
  shared.$('start-ar').onclick = () => { location.href = '/expert.html?create=1' }
  shared.status('这台设备打不开 AR 相机，所以没有创建房间。在电脑上请点“在电脑上创建房间”，再用手机扫码加入')
}
shared.bindPhoneCamera()
shared.bindPhoneUi()
const cameraChecked = shared.prepareAR()
if (shared.resumeCode || shared.simulationEnabled) openRoom()
else cameraChecked.then(() => {
  if (shared.arReady) openRoom()
  else if (!shared.arCompatible) suggestComputerRoom()
  else shared.$('room-code').textContent = '未创建'
})
