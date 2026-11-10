import {MSG, ERR, END} from '../protocol.js'
import {invitationLink} from '../share-link.js'

export function createPhoneUi(shared) {
  shared.participants = []
  shared.joinRequests = []
  shared.annotationLock = null
  shared.serverText = {
    [ERR.TOO_MANY_ATTEMPTS]: '房间码试错太多次了，请等 10 分钟再加入',
    [ERR.LOGIN_REQUIRED]: '登录后才能创建房间，请先去登录',
    [END.ROOM_EXPIRED]: '房间已过期，请让对方重新发一个链接',
    [ERR.ROLE_TAKEN]: '这个房间已经有一部手机在共享画面了',
    [ERR.ROOM_LIMIT]: '你开的房间太多了。请在电脑上打开“创建房间”页面，结束不用的房间后再试',
    [END.OWNER_ENDED]: '发起者已结束房间',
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
      const request = shared.joinRequests[0]
      if (!request) return
      if (!shared.running && !shared.simulationEnabled) shared.startAR()
      shared.send({type: MSG.APPROVE, participantId: request.participantId})
      finishJoinRequest(request.participantId)
    }
    shared.$('reject-join').onclick = () => {
      const request = shared.joinRequests[0]
      if (!request) return
      shared.send({type: MSG.REJECT, participantId: request.participantId})
      finishJoinRequest(request.participantId)
      shared.status('已拒绝，对方看不到你的画面')
    }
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
      shared.send({type: MSG.END_ROOM})
      shared.room.close()
      shared.stopMedia()
      if (shared.code) sessionStorage.removeItem(`pointhere-room-${shared.code}`)
      setTimeout(() => { location.href = '/' }, 100)
    }
    if (!isSecureContext) shared.$('secure-warning').textContent = '这个地址不能打开相机，请用 https 开头的链接。'
  }

  function showJoinRequest(msg) {
    shared.peerOnline = true
    if (!shared.joinRequests.some(request => request.participantId === msg.participantId)) shared.joinRequests.push(msg)
    renderJoinRequest()
    shared.status('同意后，对方能看到你的相机画面，并和你通话')
  }
  function renderJoinRequest() {
    const request = shared.joinRequests[0]
    if (!request) return shared.$('join-request').classList.add('hidden')
    shared.$('join-request-text').textContent = `${request.name || '对方'}想看你的画面，允许吗？`
    shared.$('join-request').classList.remove('hidden')
    // Invited and asked before the camera is on: say plainly that nothing is being shared yet
    shared.$('camera-off').classList.toggle('hidden', shared.running)
    shared.updateApprovalButton()
  }
  function finishJoinRequest(id) {
    shared.joinRequests = shared.joinRequests.filter(request => request.participantId !== id)
    renderJoinRequest()
  }
  function clearJoinRequests() { shared.joinRequests.length = 0; renderJoinRequest() }
  function renderMembers() {
    const viewers = shared.participants.filter(p => p.role === 'expert')
    shared.$('phone-viewer-count').textContent = `${viewers.filter(p => p.online && p.approved).length} 人在看`
    shared.$('phone-viewer-list').replaceChildren(...viewers.map(person => {
      const row = document.createElement('div'); row.className = 'member-row'; row.dataset.participantId = person.id
      const name = document.createElement('span'); name.textContent = person.name
      const state = document.createElement('small')
      state.textContent = shared.annotationLock?.holder === person.id ? '正在标注' : !person.online ? '等待重连' : person.approved ? '在线' : '等待同意'
      name.append(state)
      const remove = document.createElement('button'); remove.className = 'secondary'; remove.textContent = '移出'
      remove.setAttribute('aria-label', `移出 ${person.name}`)
      remove.onclick = () => {
        if (confirm(`要移出${person.name}吗？对方会退出房间，无法直接重新连接。`)) shared.send({type: MSG.REMOVE, participantId: person.id})
      }
      row.append(name, remove); return row
    }))
  }
  function updateParticipants(participants) {
    shared.participants = participants
    for (const id of shared.connections.keys()) {
      if (!participants.some(p => p.id === id && p.online && p.approved)) shared.resetConnection(id)
    }
    shared.joinRequests = shared.joinRequests.filter(request => participants.some(p => p.id === request.participantId && p.online && !p.approved))
    renderJoinRequest(); renderMembers()
  }
  function updateLock(msg) {
    shared.annotationLock = msg
    if (shared.frozen && shared.frozen.owner !== msg.holder) shared.discardFreeze(shared.frozen.owner)
    if (shared.pendingFreeze && shared.pendingFreeze.owner !== msg.holder) shared.discardFreeze(shared.pendingFreeze.owner)
    const status = shared.$('phone-lock-status')
    status.textContent = msg.holder ? `${msg.name}正在标注，请先别动手机` : ''
    status.classList.toggle('hidden', !msg.holder)
    renderMembers()
  }

  return {showJoinRequest, finishJoinRequest, clearJoinRequests, updateParticipants, updateLock, status, pill, updateApprovalButton, bindPhoneUi}
}
