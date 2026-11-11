import {MSG} from '../protocol.js'
import {createPeer} from '../room.js'

// Audio between viewers has independent peers and never rebuilds the phone connection.
export function createExpertVoice(shared) {
  const peers = shared.voicePeers = new Map()
  function closeVoice(id) {
    const c = peers.get(id)
    if (!c) return
    c.peer.close(); c.audio.srcObject = null; c.audio.remove(); peers.delete(id)
  }
  function stopVoicePeers() { for (const id of peers.keys()) closeVoice(id) }
  function createVoice(id, mediaId = null) {
    const audio = document.createElement('audio')
    audio.autoplay = true; audio.setAttribute('playsinline', ''); audio.dataset.voicePeer = id
    document.body.append(audio)
    const initiator = shared.participantId < id
    const c = {id, audio, mediaId: initiator ? crypto.randomUUID() : mediaId, initiator, pending: [], failed: false}
    peers.set(id, c)
    c.peer = createPeer(signal => {
      if (peers.get(id) === c && c.mediaId) shared.send({type: MSG.VIEWER_SIGNAL, to: id, mediaId: c.mediaId, signal})
    }, (stream, track) => {
      if (peers.get(id) !== c || track.kind !== 'audio') return
      audio.srcObject = stream || new MediaStream([track]); audio.play().catch(() => {})
    }, state => {
      if (peers.get(id) !== c) return
      c.failed = state === 'failed' || state === 'disconnected'
      if (state === 'connected') c.iceRestarted = false
      // The side that started the call looks once for a new network path; a lasting failure shows “Can’t hear”
      else if (c.failed && c.initiator && !c.iceRestarted) {
        c.iceRestarted = true
        setTimeout(() => {
          if (peers.get(id) === c && c.peer.pc.connectionState !== 'connected' && c.peer.pc.signalingState === 'stable') c.peer.offer({iceRestart: true}).catch(() => {})
        }, state === 'failed' ? 0 : 3000)
      }
      shared.renderMembers()
    }, shared.iceServers, async pc => {
      // Answer on the transceiver created by the remote offer, rather than adding another m-line.
      const audio = pc.getTransceivers().find(t => t.receiver.track.kind === 'audio')
      audio.direction = 'sendrecv'
      c.sender = audio.sender
      await c.sender.replaceTrack(shared.micStream?.getAudioTracks()[0] || null)
    })
    if (initiator) c.sender = c.peer.pc.addTransceiver('audio', {direction: 'sendrecv'}).sender
    const track = shared.micStream?.getAudioTracks()[0]
    c.microphoneReady = track && c.sender ? c.sender.replaceTrack(track) : Promise.resolve()
    if (initiator) c.microphoneReady.then(() => c.peer.offer()).catch(() => { c.failed = true; shared.renderMembers() })
    return c
  }
  function syncVoicePeers() {
    const self = shared.participants.find(p => p.id === shared.participantId)
    const wanted = !shared.terminalMessage && self?.approved && self.online
      ? shared.participants.filter(p => p.role === 'expert' && p.id !== shared.participantId && p.approved && p.online) : []
    for (const id of peers.keys()) if (!wanted.some(p => p.id === id)) closeVoice(id)
    for (const p of wanted) if (!peers.has(p.id)) createVoice(p.id)
  }
  async function updateVoiceMicrophone() {
    const track = shared.micStream?.getAudioTracks()[0] || null
    await Promise.all([...peers.values()].filter(c => c.sender).map(c => c.sender.replaceTrack(track).catch(() => { c.failed = true; shared.renderMembers() })))
  }
  async function handleVoiceSignal(msg) {
    if (!msg.signal || !shared.participants.some(p => p.id === msg.from && p.role === 'expert' && p.approved && p.online)) return
    let c = peers.get(msg.from)
    if (!c) return
    if (!c.initiator && msg.signal.description?.type === 'offer') {
      if (c.mediaId && c.mediaId !== msg.mediaId) { closeVoice(msg.from); c = createVoice(msg.from, msg.mediaId) }
      c.mediaId = msg.mediaId
      await c.microphoneReady
      await c.peer.receive(msg.signal)
      for (const queued of c.pending.splice(0)) if (queued.mediaId === c.mediaId) await c.peer.receive(queued.signal)
      return
    }
    if (!c.mediaId && msg.signal.candidate) { if (c.pending.length < 64) c.pending.push(msg); return }
    if (msg.mediaId === c.mediaId) await c.peer.receive(msg.signal)
  }
  async function receiveVoiceSignal(msg) {
    try { await handleVoiceSignal(msg) }
    catch {
      const c = peers.get(msg.from)
      if (c) { c.failed = true; shared.renderMembers() }
    }
  }
  function bindVoicePlayback() {
    document.addEventListener('pointerdown', () => {
      for (const {audio} of peers.values()) if (audio.srcObject && audio.paused) audio.play().catch(() => {})
    }, {passive: true})
  }
  return {syncVoicePeers, stopVoicePeers, updateVoiceMicrophone, receiveVoiceSignal, bindVoicePlayback}
}
