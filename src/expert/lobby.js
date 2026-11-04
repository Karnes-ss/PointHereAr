import {connectRoom} from '../room.js'
import {invitationLink} from '../share-link.js'
import qrcode from 'qrcode-generator'

export function createExpertLobby(shared) {
  shared.roomCode = ''
  shared.expiryTimer = null

  function lobby(title, sub) { shared.$('lobby-title').textContent = title; shared.$('lobby-sub').textContent = sub }

  function peerStatus(online) {
    document.body.dataset.stage = online ? 'session' : 'lobby'
    if (!online && document.fullscreenElement) document.exitFullscreen().catch(() => {})
    shared.$('peer-status').textContent = online ? '对方已加入' : '等待对方加入'
    shared.$('peer-status').classList.toggle('good', online)
    shared.$('freeze-btn').disabled = !online
    shared.$('clear-expert').disabled = !online
    shared.$('undo-expert').disabled = !online
    shared.updateLockControls()
  }

  function stopExpiry() { clearInterval(shared.expiryTimer); shared.expiryTimer = null }

  function startExpiry(ms) {
    shared.stopExpiry()
    const deadline = Date.now() + ms
    const tick = () => {
      const left = deadline - Date.now()
      if (left <= 0) { shared.stopExpiry(); return shared.inviteExpired() }
      const element = shared.$('invite-expiry')
      element.textContent = `还有 ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')} 失效。`
      element.classList.toggle('soon', left <= 120_000)
    }
    tick()
    shared.expiryTimer = setInterval(tick, 1000)
  }

  function inviteExpired() {
    shared.$('invite-info').classList.add('hidden')
    shared.$('peer-status').textContent = '邀请已过期'
    shared.lobby('邀请已过期', '这个邀请 15 分钟内没人加入，已经失效。请重新创建房间，再把新链接发给对方。')
    shared.$('create-room').classList.remove('created')
    shared.$('create-room').textContent = '重新创建房间'
    shared.status('邀请已过期，请重新创建房间')
  }

  async function showInvite(code) {
    shared.$('invite-steps').dataset.step = '2'
    shared.$('invite-link').textContent = '正在生成链接…'
    shared.$('invite-qr').textContent = ''
    try {
      const link = await invitationLink(`/phone.html?room=${code}`)
      if (shared.roomCode !== code) return
      const qr = qrcode(0, 'M')
      qr.addData(link); qr.make()
      shared.$('invite-link').textContent = link
      shared.$('invite-qr').innerHTML = qr.createSvgTag({margin: 0, scalable: true})
    } catch (error) {
      if (shared.roomCode !== code) return
      shared.$('invite-link').textContent = error.message
      shared.$('invite-qr').textContent = '链接准备好后，这里显示二维码'
    }
  }

  function join(raw, create = false) {
    const code = create ? null : raw.trim().toUpperCase()
    shared.stopExpiry()
    if (!create && !/^[A-Z2-9]{6}$/.test(code)) return shared.status('房间码是 6 位字母或数字，请检查一下')
    const ownerToken = !create ? sessionStorage.getItem(`pointhere-expert-${code}`) : null
    shared.isCreator = false; shared.participantId = null
    shared.participants = []; shared.annotationLock = null; shared.activated = false
    shared.releasePending = false
    shared.updateInviteButtons()
    shared.room?.close(); shared.peer?.close(); shared.peer = null
    shared.peerOnline = false; shared.approved = false; shared.rtcConnected = false; shared.peerStatus(false)
    shared.terminalMessage = null
    shared.notice.clear()
    shared.$('invite-info').classList.add('hidden')
    shared.roomCode = code || ''
    shared.$('session-code').textContent = shared.roomCode
    shared.lobby(create ? '创建房间' : `加入房间 ${code}`, create ? '正在创建房间…' : '正在进入房间…')
    shared.$('create-room').textContent = '创建房间'
    shared.$('create-room').classList.remove('created')
    shared.stopMedia()
    shared.$('mute-expert').disabled = true
    shared.$('mute-expert').textContent = '静音'
    shared.$('enable-mic-expert').classList.remove('hidden')
    shared.$('audio-status').textContent = '点“开启语音”，就能和对方通话'
    if (!create) {
      shared.$('room-input').value = code
      history.replaceState(null, '', `/expert.html?room=${code}${ownerToken ? '&own=1' : ''}`)
    }
    shared.status(create ? '正在创建房间…' : '正在加入房间…')
    const connection = connectRoom('expert', code, msg => shared.handleRoomMessage(connection, msg), (state, details) => shared.handleRoomState(connection, state, details), ownerToken, create)
    shared.room = connection
    return true
  }

  function bindExpertLobby() {
    shared.$('join-btn').onclick = () => { if (shared.join(shared.$('room-input').value)) shared.acquireMicrophone() }
    shared.$('create-room').onclick = () => { shared.join('', true); shared.acquireMicrophone() }
    shared.$('create-room').disabled = false
    shared.$('join-btn').disabled = false
    shared.$('copy-phone-link').onclick = async () => {
      const code = shared.$('invite-code').textContent
      let link
      try { link = await invitationLink(`/phone.html?room=${code}`) }
      catch (error) { return shared.status(error.message) }
      try { await navigator.clipboard.writeText(link); shared.status('链接已复制，发给对方，让对方用手机打开') }
      catch { shared.status(`没能自动复制，请把这个链接发给对方：${link}`) }
    }
    for (const id of ['invite-more-lobby', 'invite-more-session']) shared.$(id).onclick = copyViewerLink
    shared.$('room-input').onkeydown = event => { if (event.key === 'Enter') shared.join(shared.$('room-input').value) }
  }

  function updateInviteButtons() {
    for (const id of ['invite-more-lobby', 'invite-more-session']) shared.$(id).classList.toggle('hidden', !shared.isCreator || !shared.activated)
  }
  async function copyViewerLink() {
    let link
    try { link = await invitationLink(`/expert.html?room=${shared.roomCode}`) }
    catch (error) { return shared.status(error.message) }
    try { await navigator.clipboard.writeText(link); shared.status('观看链接已复制，可以邀请其他人一起看') }
    catch { shared.status(`没能自动复制，请把这个链接发给对方：${link}`) }
  }

  return {updateInviteButtons, lobby, peerStatus, stopExpiry, startExpiry, inviteExpired, showInvite, join, bindExpertLobby}
}
