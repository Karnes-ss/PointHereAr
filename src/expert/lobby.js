import {MSG} from '../protocol.js'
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
    shared.$('peer-status').textContent = online ? 'They joined' : 'Waiting for them to join'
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
      element.textContent = `Expires in ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}.`
      element.classList.toggle('soon', left <= 120_000)
    }
    tick()
    shared.expiryTimer = setInterval(tick, 1000)
  }

  function inviteExpired() {
    shared.$('invite-info').classList.add('hidden')
    shared.$('peer-status').textContent = 'Invite expired'
    shared.lobby('Invite expired', 'No one joined within 15 minutes, so this invite expired. Create a new room and send the new link.')
    shared.$('create-room').classList.remove('created')
    shared.$('create-room').textContent = 'Create a new room'
    shared.status('The invite expired. Please create a new room')
  }

  async function showInvite(code) {
    shared.$('invite-steps').dataset.step = '2'
    shared.$('invite-link').textContent = 'Creating link…'
    shared.$('invite-qr').textContent = ''
    try {
      const link = await invitationLink(`/join?room=${code}`)
      if (shared.roomCode !== code) return
      const qr = qrcode(0, 'M')
      qr.addData(link); qr.make()
      shared.$('invite-link').textContent = link
      shared.$('invite-qr').innerHTML = qr.createSvgTag({margin: 0, scalable: true})
    } catch (error) {
      if (shared.roomCode !== code) return
      shared.$('invite-link').textContent = error.message
      shared.$('invite-qr').textContent = 'The QR code appears here once the link is ready'
    }
  }

  function join(raw, create = false) {
    const code = create ? null : raw.trim().toUpperCase()
    shared.stopExpiry()
    if (!create && !/^[A-Z2-9]{6}$/.test(code)) return shared.status('A room code is 6 letters or digits. Please check it')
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
    shared.lobby(create ? 'Create room' : `Join room ${code}`, create ? 'Creating room…' : 'Entering the room…')
    shared.$('create-room').textContent = 'Create room'
    shared.$('create-room').classList.remove('created')
    shared.stopMedia()
    shared.$('mute-expert').disabled = true
    shared.$('mute-expert').textContent = 'Mute'
    shared.$('enable-mic-expert').classList.remove('hidden')
    shared.$('audio-status').textContent = 'Click “Join audio” to talk with them'
    if (!create) {
      shared.$('room-input').value = code
      history.replaceState(null, '', `/expert.html?room=${code}${ownerToken ? '&own=1' : ''}`)
    }
    shared.status(create ? 'Creating room…' : 'Joining the room…')
    const connection = connectRoom('expert', code, msg => shared.handleRoomMessage(connection, msg), (state, details) => shared.handleRoomState(connection, state, details), ownerToken, create, shared.guestName || '')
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
      try { link = await invitationLink(`/join?room=${code}`) }
      catch (error) { return shared.status(error.message) }
      try { await navigator.clipboard.writeText(link); shared.status('Link copied. Send it so they can open it on their phone') }
      catch { shared.status(`Couldn’t copy automatically. Send this link: ${link}`) }
    }
    for (const id of ['invite-more-lobby', 'invite-more-session']) shared.$(id).onclick = copyViewerLink
    shared.$('room-input').onkeydown = event => { if (event.key === 'Enter') shared.join(shared.$('room-input').value) }
    shared.$('leave-room').onclick = () => {
      shared.send({type: MSG.LEAVE})
      shared.room?.close()
      if (shared.roomCode) sessionStorage.removeItem(`pointhere-expert-${shared.roomCode}`)
      location.href = '/'
    }
    shared.$('end-room').onclick = () => {
      if (confirm('Everyone in the room will leave. End the room?')) shared.send({type: MSG.END_ROOM})
    }
    loadMyRooms()
  }

  // The initiator's open rooms, so reaching the room limit always comes with a way out
  async function loadMyRooms() {
    let rooms
    try {
      const response = await fetch('/api/rooms/mine', {cache: 'no-store'})
      if (!response.ok) return shared.$('my-rooms').classList.add('hidden')
      rooms = (await response.json()).rooms
    } catch { return }
    shared.$('my-rooms').classList.toggle('hidden', !rooms.length)
    shared.$('my-rooms-list').replaceChildren(...rooms.map(myRoomRow))
  }
  function myRoomRow(room) {
    const row = document.createElement('li')
    const current = !!shared.room && room.code === shared.roomCode
    const label = document.createElement('span')
    label.textContent = `${room.code}${current ? ' (current)' : ''}`
    const detail = document.createElement('small')
    const time = new Date(room.createdAt).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})
    detail.textContent = `${room.createdBy === 'phone' ? 'Started on phone' : 'Started on computer'} · ${room.status} · created ${time}`
    label.append(detail)
    row.append(label)
    if (!current) {
      const back = document.createElement('button'); back.className = 'secondary'; back.textContent = 'Return to room'
      back.onclick = () => {
        if (room.createdBy === 'phone') location.href = `/phone.html?room=${room.code}`
        else if (shared.join(room.code)) shared.acquireMicrophone()
      }
      row.append(back)
    }
    const end = document.createElement('button'); end.className = 'secondary'; end.textContent = 'End'
    end.setAttribute('aria-label', `End room ${room.code}`)
    end.onclick = () => endMyRoom(room.code)
    row.append(end)
    return row
  }
  async function endMyRoom(code) {
    if (!confirm(`End room ${code}? Everyone in it will leave.`)) return
    const response = await fetch(`/api/rooms/${code}/end`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'}).catch(() => null)
    const result = response ? await response.json().catch(() => ({})) : {}
    shared.status(response?.ok ? `Room ${code} ended. You can create a new room now` : result.error || 'Can’t reach the network. Please try again later')
    loadMyRooms()
  }

  function updateInviteButtons() {
    for (const id of ['invite-more-lobby', 'invite-more-session']) shared.$(id).classList.toggle('hidden', !shared.isCreator || !shared.activated)
  }
  async function copyViewerLink() {
    let link
    try { link = await invitationLink(`/expert.html?room=${shared.roomCode}`) }
    catch (error) { return shared.status(error.message) }
    try { await navigator.clipboard.writeText(link); shared.status('Viewer link copied. Send it to invite others to watch') }
    catch { shared.status(`Couldn’t copy automatically. Send this link: ${link}`) }
  }

  return {updateInviteButtons, lobby, peerStatus, stopExpiry, startExpiry, inviteExpired, showInvite, join, bindExpertLobby, loadMyRooms}
}
