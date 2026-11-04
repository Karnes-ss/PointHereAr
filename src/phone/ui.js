import {MSG, ERR, END} from '../protocol.js'
import {invitationLink} from '../share-link.js'

export function createPhoneUi(shared) {
  shared.serverText = {
    [ERR.TOO_MANY_ATTEMPTS]: '房间码试错太多次了，请等 10 分钟再加入',
    [ERR.LOGIN_REQUIRED]: '登录后才能创建房间，请先去登录',
    [END.ROOM_EXPIRED]: '房间已过期，请让对方重新发一个链接',
    [ERR.ROLE_TAKEN]: '这个房间已经有一部手机在共享画面了',
  }
  shared.friendlyServerText = (code, message) => shared.serverText[code] || message

  function status(message) { shared.$('phone-status').textContent = message }

  function pill(message, active = false) {
    shared.$('tracking-pill').textContent = message
    shared.$('tracking-pill').classList.toggle('good', active)
  }

  function updateApprovalButton() {
    const button = shared.$('approve-join')
    if (shared.running || shared.simulationEnabled) {
      button.disabled = false
      button.textContent = '允许共享'
    } else if (!shared.arCompatible) {
      button.disabled = true
      button.textContent = '这台手机打不开空间相机'
    } else if (shared.arReady) {
      button.disabled = false
      button.textContent = '允许共享并打开相机'
    } else {
      button.disabled = true
      button.textContent = '正在准备相机…'
    }
  }

  function bindPhoneUi() {
    shared.$('start-ar').onclick = shared.startAR
    shared.$('start-sim').onclick = shared.startSim
    if (shared.simulationEnabled) shared.$('start-sim').classList.remove('hidden')
    shared.$('approve-join').onclick = () => {
      if (!shared.running && !shared.simulationEnabled && !shared.arReady) return
      shared.$('join-request').classList.add('hidden')
      if (!shared.running && !shared.simulationEnabled) shared.startAR()
      shared.send({type: MSG.APPROVE})
    }
    shared.$('reject-join').onclick = () => { shared.$('join-request').classList.add('hidden'); shared.send({type: MSG.REJECT}); shared.status('已拒绝，对方看不到你的画面') }
    shared.$('retry-mic-phone').onclick = shared.acquireMicrophone
    shared.$('mute-phone').onclick = () => {
      const track = shared.micStream?.getAudioTracks()[0]
      if (!track) return
      track.enabled = !track.enabled
      shared.$('mute-phone').textContent = track.enabled ? '静音' : '取消静音'
      shared.$('audio-status').textContent = track.enabled ? '麦克风已开启' : '你已静音'
    }
    shared.$('copy-link').onclick = async () => {
      let link
      try { link = await invitationLink(`/expert.html?room=${shared.code}`) }
      catch (error) { return shared.status(error.message) }
      try { await navigator.clipboard.writeText(link); shared.status('链接已复制，发给要帮你看画面的人') }
      catch { shared.status(`没能自动复制，请把这个链接发给对方：${link}`) }
    }
    shared.$('clear-phone').onclick = () => { shared.clearMarkers(); shared.send({type: MSG.CLEAR}); shared.status('标注已清除') }
    shared.$('end-phone').onclick = () => {
      shared.retryMedia.clear()
      shared.send({type: MSG.END_ROOM})
      shared.room.close()
      shared.micStream?.getTracks().forEach(track => track.stop())
      shared.stream?.getTracks().forEach(track => track.stop())
      shared.connection.peer?.close()
      if (shared.code) sessionStorage.removeItem(`pointhere-room-${shared.code}`)
      setTimeout(() => { location.href = '/' }, 100)
    }
    if (!isSecureContext) shared.$('secure-warning').textContent = '这个地址不能打开相机，请用 https 开头的链接。'
  }

  function showJoinRequest(msg) {
    shared.peerOnline = true
    shared.$('join-request-text').textContent = `${shared.roomCreator === 'expert' ? msg.name || '对方' : '对方'}想看你的画面，允许吗？`
    shared.$('join-request').classList.remove('hidden')
    // Invited and asked before the camera is on: say plainly that nothing is being shared yet
    shared.$('camera-off').classList.toggle('hidden', shared.running)
    shared.updateApprovalButton()
    shared.status('同意后，对方能看到你的相机画面，并和你通话')
  }

  return {showJoinRequest, status, pill, updateApprovalButton, bindPhoneUi}
}
