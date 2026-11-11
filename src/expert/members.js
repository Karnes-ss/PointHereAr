import {MSG} from '../protocol.js'

export function createExpertMembers(shared) {
  shared.participantId = null
  shared.isCreator = false
  shared.participants = []
  shared.annotationLock = null
  shared.releasePending = false
  function updateLockControls() {
    const lock = shared.annotationLock
    const other = lock?.holder && lock.holder !== shared.participantId
    shared.$('freeze-btn').disabled = !shared.peerOnline || shared.freezeWanted || !!other
    shared.$('annotation-owner').textContent = lock?.holder ? `${other ? `${lock.name} is annotating` : 'You’re annotating'}` : ''
    shared.$('annotation-owner').classList.toggle('hidden', !lock?.holder)
    shared.$('clear-expert').classList.toggle('hidden', !shared.isCreator)
    // The creator ends the room for everyone; leaving is then the quieter choice
    shared.$('end-room').classList.toggle('hidden', !shared.isCreator)
    shared.$('leave-room').className = shared.isCreator ? 'glass glass-btn' : 'end'
  }
  function renderMembers() {
    const viewers = shared.participants.filter(p => p.role === 'expert' && p.approved && p.online)
    shared.$('expert-viewer-count').textContent = `${viewers.length} watching`
    shared.$('expert-viewer-list').replaceChildren(...shared.participants.map(person => {
      const row = document.createElement('div'); row.className = 'member-row'; row.dataset.participantId = person.id
      const name = document.createElement('span'); name.textContent = `${person.name}${person.id === shared.participantId ? ' (you)' : ''}`
      const state = document.createElement('small')
      state.textContent = !person.online ? 'Reconnecting' : !person.approved ? 'Waiting for approval'
        : shared.annotationLock?.holder === person.id ? 'Annotating'
          : shared.voicePeers?.get(person.id)?.failed ? 'No audio' : person.role === 'phone' ? 'Camera · Online' : 'Online'
      name.append(state); row.append(name); return row
    }))
  }
  function updateParticipants(participants) {
    shared.participants = participants
    shared.syncVoicePeers()
    renderMembers()
  }
  function updateAnnotationLock(msg) {
    const previous = shared.annotationLock
    const releasedLocally = shared.releasePending
    if (msg.holder !== shared.participantId) shared.releasePending = false
    shared.annotationLock = msg
    if (previous?.holder === shared.participantId && msg.holder !== shared.participantId
      && (!releasedLocally || msg.holder !== null) && (shared.frozen || shared.freezeWanted)) {
      shared.showLive()
      shared.status(msg.holder ? `${msg.name} is annotating. Please wait` : 'Annotating ended. Freeze again when needed')
    }
    if (msg.holder === shared.participantId && !shared.frozen && !shared.freezeWanted) releaseAnnotation()
    updateLockControls(); renderMembers()
  }
  function releaseAnnotation() {
    if (shared.annotationLock?.holder !== shared.participantId) return
    shared.releasePending = true
    shared.annotationLock = null
    shared.send({type: MSG.RELEASE_ANNOTATION})
    updateLockControls(); renderMembers()
  }
  return {updateLockControls, renderMembers, updateParticipants, updateAnnotationLock, releaseAnnotation}
}
