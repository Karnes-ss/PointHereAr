import {MSG, ERR, END} from '../protocol.js'
import {invitationLink} from '../share-link.js'

export function createPhoneUi(shared) {
  shared.participants = []
  shared.joinRequests = []
  shared.annotationLock = null
  shared.controlsCollapsed = false
  shared.serverText = {
    [ERR.TOO_MANY_ATTEMPTS]: 'Too many wrong room codes. Please wait 10 minutes',
    [ERR.LOGIN_REQUIRED]: 'Sign in to create a room',
    [END.ROOM_EXPIRED]: 'The room expired. Ask them to send a new link',
    [ERR.ROLE_TAKEN]: 'Another phone is already sharing in this room',
    [ERR.ROOM_LIMIT]: 'You have too many open rooms. Open “My rooms” to end one, then try again',
    [END.OWNER_ENDED]: 'The host ended the room',
  }
  shared.friendlyServerText = (code, message) => shared.serverText[code] || message

  function status(message) {
    shared.$('phone-status').textContent = message
    if (shared.terminalMessage || shared.arPreparationFailed || shared.arAttemptFailed) expandControls()
  }

  function setControlsCollapsed(collapsed) {
    shared.controlsCollapsed = collapsed
    shared.$('phone-controls-panel').dataset.collapsed = String(collapsed)
    shared.$('phone-controls-content').classList.toggle('hidden', collapsed)
    const label = collapsed ? 'Show controls' : 'Hide controls'
    const button = shared.$('phone-controls-toggle')
    button.setAttribute('aria-expanded', String(!collapsed))
    button.setAttribute('aria-label', label)
    shared.$('phone-controls-toggle-label').textContent = label
  }

  function expandControls() {
    setControlsCollapsed(false)
    shared.$('phone-controls-content').scrollTop = 0
  }

  function updateCameraLabel() {
    shared.$('phone-mode-label').textContent = !shared.running ? 'Camera off' : shared.approved ? 'Sharing camera' : 'Camera preview'
  }

  let lastMessage, lastActive
  function pill(message, active = false) {
    if (message === lastMessage && active === lastActive) return
    const pill = shared.$('tracking-pill')
    if (message !== lastMessage) {
      pill.textContent = pill.title = message
      lastMessage = message
    }
    if (active !== lastActive) {
      pill.classList.toggle('good', active)
      lastActive = active
    }
  }

  function updateApprovalButton() {
    const button = shared.$('approve-join')
    if (shared.running || shared.simulationEnabled) {
      button.disabled = false
      button.textContent = 'Allow sharing'
    } else if (shared.arPreparationFailed) {
      button.disabled = true
      button.textContent = 'Camera unavailable'
    } else if (!shared.arCompatible) {
      button.disabled = true
      button.textContent = 'This phone can’t open the AR camera'
    } else if (shared.arReady) {
      button.disabled = false
      button.textContent = 'Allow & open camera'
    } else {
      button.disabled = true
      button.textContent = 'Preparing camera…'
    }
  }

  function bindPhoneUi() {
    shared.$('phone-controls-toggle').onclick = () => setControlsCollapsed(!shared.controlsCollapsed)
    shared.$('start-ar').onclick = shared.startAR
    shared.$('retry-camera').onclick = () => location.reload()
    shared.$('start-sim').onclick = shared.startSim
    shared.$('ask-each').onchange = event => {
      shared.send({type: MSG.JOIN_POLICY, askEach: event.target.checked})
      renderJoinRequest()
    }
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
      shared.status('Declined. They can’t see your camera')
    }
    shared.$('retry-mic-phone').onclick = shared.acquireMicrophone
    shared.$('mute-phone').onclick = () => {
      const track = shared.micStream?.getAudioTracks()[0]
      if (!track) return
      track.enabled = !track.enabled
      shared.$('mute-phone').textContent = track.enabled ? 'Mute' : 'Unmute'
      shared.$('audio-status').textContent = track.enabled ? 'Microphone on' : 'You’re muted'
    }
    shared.$('copy-link').onclick = async () => {
      let link
      try { link = await invitationLink(`/expert.html?room=${shared.code}`) }
      catch (error) { return shared.status(error.message) }
      try { await navigator.clipboard.writeText(link); shared.status('Link copied. Send it to whoever will help') }
      catch { shared.status(`Couldn’t copy automatically. Send this link: ${link}`) }
    }
    shared.$('clear-phone').onclick = () => { shared.clearMarkers(); shared.send({type: MSG.CLEAR}); shared.status('Annotations cleared') }
    shared.$('end-phone').onclick = () => {
      shared.send({type: MSG.END_ROOM})
      shared.room.close()
      shared.stopMedia()
      if (shared.code) sessionStorage.removeItem(`pointhere-room-${shared.code}`)
      setTimeout(() => { location.href = '/' }, 100)
    }
    if (!isSecureContext) shared.$('secure-warning').textContent = 'The camera needs a link that starts with https.'
  }

  function showJoinRequest(msg) {
    shared.peerOnline = true
    if (!shared.joinRequests.some(request => request.participantId === msg.participantId)) shared.joinRequests.push(msg)
    expandControls()
    renderJoinRequest()
    shared.status('If you allow it, they can see your camera and talk with you')
  }
  function renderJoinRequest() {
    const request = shared.joinRequests[0]
    if (!request) return shared.$('join-request').classList.add('hidden')
    shared.$('join-request-text').textContent = `${request.name || 'Someone'} wants to see your camera. Allow?`
    shared.$('join-request-later').classList.toggle('hidden', shared.consented || shared.$('ask-each').checked)
    shared.$('join-request').classList.remove('hidden')
    // Invited and asked before the camera is on: say plainly that nothing is being shared yet
    shared.$('camera-off').classList.toggle('hidden', shared.running)
    shared.updateApprovalButton()
  }
  let toastTimer
  function joinedToast(name) {
    const toast = shared.$('join-toast')
    toast.textContent = `${name} joined`
    toast.classList.remove('hidden')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 4000)
  }
  function finishJoinRequest(id) {
    shared.joinRequests = shared.joinRequests.filter(request => request.participantId !== id)
    renderJoinRequest()
  }
  function clearJoinRequests() { shared.joinRequests.length = 0; renderJoinRequest() }
  function renderMembers() {
    const viewers = shared.participants.filter(p => p.role === 'expert')
    shared.$('phone-viewer-count').textContent = `${viewers.filter(p => p.online && p.approved).length} watching`
    shared.$('phone-viewer-list').replaceChildren(...viewers.map(person => {
      const row = document.createElement('div'); row.className = 'member-row'; row.dataset.participantId = person.id
      const name = document.createElement('span'); name.textContent = person.name
      const state = document.createElement('small')
      state.textContent = shared.annotationLock?.holder === person.id ? 'Annotating' : !person.online ? 'Reconnecting' : person.approved ? 'Online' : 'Waiting for approval'
      name.append(state)
      const remove = document.createElement('button'); remove.className = 'secondary'; remove.textContent = 'Remove'
      remove.setAttribute('aria-label', `Remove ${person.name}`)
      remove.onclick = () => {
        if (confirm(`Remove ${person.name}? They will leave the room and can’t reconnect directly.`)) shared.send({type: MSG.REMOVE, participantId: person.id})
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
    status.textContent = msg.holder ? `${msg.name} is annotating. Hold your phone still` : ''
    status.classList.toggle('hidden', !msg.holder)
    renderMembers()
  }

  return {showJoinRequest, finishJoinRequest, joinedToast, clearJoinRequests, updateParticipants, updateLock, status, pill, updateCameraLabel, updateApprovalButton, expandControls, bindPhoneUi}
}
