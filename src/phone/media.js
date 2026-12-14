import {MSG} from '../protocol.js'
import {createPeer} from '../room.js'

export function createPhoneMedia(shared) {
  const connections = shared.connections = new Map()
  shared.stream = shared.micStream = undefined
  shared.micPromise = null
  shared.mediaEpoch = 0
  const primaryAudio = shared.$('remote-audio')
  const retryButton = shared.$('retry-media-phone')
  function updateRetry() {
    const failed = [...connections.values()].some(c => c.failed)
    if (failed && retryButton.classList.contains('hidden')) shared.expandControls?.()
    retryButton.classList.toggle('hidden', !failed)
    retryButton.disabled = false
  }
  function waitForMedia(c) {
    clearTimeout(c.waitTimer); c.failed = false; updateRetry()
    c.waitTimer = setTimeout(() => {
      c.failed = true; updateRetry()
      shared.status('Someone’s video and sound didn’t connect. Tap “Reconnect” to try again')
    }, 15_000)
  }
  shared.retryMedia = {clear() {
    for (const c of connections.values()) { clearTimeout(c.waitTimer); c.failed = false }
    updateRetry()
  }}
  retryButton.onclick = () => {
    for (const c of connections.values()) if (c.failed) {
      waitForMedia(c); shared.send({type: MSG.MEDIA_RETRY, to: c.id})
    }
    shared.status('Reconnecting video and sound…')
  }
  function connectionFor(id) {
    let c = connections.get(id)
    if (!c) {
      const audio = !primaryAudio.dataset.viewerId ? primaryAudio : document.createElement('audio')
      audio.autoplay = true; audio.setAttribute('playsinline', '')
      audio.dataset.viewerId = id
      if (!audio.isConnected) document.querySelector('.phone-shell').append(audio)
      c = {id, peer: null, mediaId: null, ready: false, remoteAudio: audio, failed: false}
      connections.set(id, c)
    }
    return c
  }
  // Before waiting on the button: one new network path on the same connection, then one
  // fresh connection. Both reset once media flows again; the button stays available throughout.
  function healed(c) {
    clearTimeout(c.waitTimer); clearTimeout(c.recoverTimer)
    c.failed = c.iceRestarted = c.rebuilt = false
    updateRetry()
  }
  function recover(c, peer, delay = 0) {
    clearTimeout(c.recoverTimer)
    c.recoverTimer = setTimeout(() => {
      if (connections.get(c.id) !== c || c.peer !== peer) return
      // A repaired path does not always announce itself, so look at the state too
      if (peer.pc.connectionState === 'connected') return healed(c)
      if (!c.iceRestarted) {
        if (peer.pc.signalingState !== 'stable') return recover(c, peer, 2000)
        c.iceRestarted = true
        peer.offer({iceRestart: true}).catch(error => console.warn(error))
        return recover(c, peer, 8000)
      }
      if (!c.rebuilt) {
        c.rebuilt = true
        shared.send({type: MSG.MEDIA_RETRY, to: c.id})
      }
    }, delay)
  }
  function recoverAll() {
    for (const c of connections.values()) if (c.peer && c.peer.pc.connectionState !== 'connected') recover(c, c.peer)
  }
  function closeConnection(c) {
    clearTimeout(c.voiceOnlyTimer); clearTimeout(c.waitTimer); clearTimeout(c.recoverTimer)
    c.peer?.close(); c.peer = null; c.ready = false
    c.remoteAudio.pause(); c.remoteAudio.srcObject = null
    delete c.remoteAudio.dataset.viewerId
    if (c.remoteAudio !== primaryAudio) c.remoteAudio.remove()
    connections.delete(c.id)
    shared.discardFreeze?.(c.id)
  }
  function resetConnection(id) {
    if (id) { const c = connections.get(id); if (c) closeConnection(c) }
    else {
      for (const c of connections.values()) closeConnection(c)
      shared.discardFreeze?.()
      shared.clearJoinRequests?.()
    }
    shared.approved = connections.size > 0
    shared.peerOnline = shared.approved
    if (!shared.approved) shared.stopCapture?.()
    shared.updateCameraLabel?.()
    updateRetry()
  }
  function stopMedia() {
    resetConnection()
    shared.$('audio-status').textContent = 'Microphone off'
    shared.mediaEpoch++; shared.micPromise = null
    shared.pill('Camera off')
    shared.running = false; shared.mode = null
    shared.updateCameraLabel?.()
    shared.micStream?.getTracks().forEach(track => track.stop()); shared.micStream = null
    shared.stream?.getTracks().forEach(track => track.stop()); shared.stream = null
    try { window.XR8?.stop?.() } catch {}
  }
  function offer(c) {
    const peer = c.peer
    peer?.offer().catch(error => {
      if (connections.get(c.id) !== c || c.peer !== peer) return
      console.warn(error); c.failed = true; updateRetry()
    })
  }
  async function acquireMicrophone() {
    if (shared.micStream) return
    if (shared.micPromise) return shared.micPromise
    const epoch = shared.mediaEpoch
    shared.$('audio-status').textContent = 'Turning on microphone…'
    shared.micPromise = (async () => {
      try {
        const acquired = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})
        if (epoch !== shared.mediaEpoch || shared.terminalMessage) { acquired.getTracks().forEach(track => track.stop()); return }
        shared.micStream = acquired
        shared.$('mute-phone').disabled = false
        shared.$('retry-mic-phone').classList.add('hidden')
        shared.$('audio-status').textContent = 'Microphone on'
        for (const c of connections.values()) if (c.peer) { c.peer.addStream(acquired); offer(c) }
      } catch {
        if (epoch !== shared.mediaEpoch) return
        shared.$('retry-mic-phone').classList.remove('hidden')
        shared.expandControls?.()
        shared.$('audio-status').textContent = 'Couldn’t turn on the microphone. Allow microphone access in the browser, then tap “Turn on microphone”'
      } finally { if (epoch === shared.mediaEpoch) shared.micPromise = null }
    })()
    return shared.micPromise
  }
  function startOne(c, allowVoiceOnly = false) {
    if (shared.forceRelay || !c.ready || c.peer || !shared.running || connections.get(c.id) !== c) return
    if (!shared.stream && !allowVoiceOnly) {
      c.voiceOnlyTimer ||= setTimeout(() => { c.voiceOnlyTimer = null; startOne(c, true) }, 2000)
      return
    }
    clearTimeout(c.voiceOnlyTimer); c.voiceOnlyTimer = null
    if (!shared.stream && !shared.micStream) return
    const mediaId = c.mediaId
    const peer = c.peer = createPeer(signal => shared.send({type: MSG.SIGNAL, to: c.id, signal, mediaId}), (stream, track) => {
      if (track.kind !== 'audio' || c.peer !== peer) return
      c.remoteAudio.srcObject = stream || new MediaStream([track])
      c.remoteAudio.play().catch(() => {
        if (connections.get(c.id) === c && c.peer === peer) shared.$('audio-status').textContent = 'Sound isn’t playing yet. Tap the screen to start it'
      })
    }, state => {
      if (connections.get(c.id) !== c || c.peer !== peer) return
      if (state === 'connected') {
        healed(c)
        shared.status('They can see your camera and can start annotating')
      } else if (state === 'failed') { clearTimeout(c.waitTimer); c.failed = true; updateRetry(); recover(c, peer) }
      // A brief drop often heals by itself; look for a new path only if it lasts
      else if (state === 'disconnected') { waitForMedia(c); recover(c, peer, 3000) }
    }, c.iceServers)
    if (shared.stream) peer.addStream(shared.stream)
    if (shared.micStream) peer.addStream(shared.micStream)
    offer(c)
  }
  function startPeer() { for (const c of connections.values()) startOne(c) }
  function shareStream() {
    for (const c of connections.values()) {
      if (c.peer) { c.peer.addStream(shared.stream); offer(c) }
      else startOne(c)
    }
  }
  function approveViewer(msg) {
    resetConnection(msg.participantId)
    const c = connectionFor(msg.participantId)
    c.iceServers = msg.iceServers
    shared.approved = shared.peerOnline = true
    shared.updateCameraLabel?.()
  }
  function readyViewer(msg) {
    const c = connections.get(msg.from)
    if (!c) return
    c.peer?.close(); c.peer = null
    c.remoteAudio.srcObject = null
    c.mediaId = msg.mediaId; c.ready = true
    waitForMedia(c); startOne(c)
  }
  async function receiveSignal(msg) {
    const c = connections.get(msg.from)
    if (c && c.mediaId === msg.mediaId) await c.peer?.receive(msg.signal)
  }
  function relayTargets() {
    const videoAvailable = shared.stream?.getVideoTracks().some(track => track.readyState === 'live')
    const targets = []
    for (const c of connections.values()) {
      if (c.id === shared.frozen?.owner) continue
      if (!videoAvailable || c.peer?.pc.connectionState !== 'connected') targets.push(c.id)
    }
    return targets
  }
  function bindPhoneMedia() {
    document.addEventListener('pointerdown', () => {
      for (const {remoteAudio: audio} of connections.values()) if (audio.srcObject && audio.paused) audio.play().catch(() => {})
    }, {passive: true})
    // Back on the network, or back from another app or the lock screen: repair at once instead of waiting
    window.addEventListener('online', recoverAll)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) recoverAll() })
  }
  return {stopMedia, resetConnection, acquireMicrophone, startPeer, shareStream, approveViewer, readyViewer, receiveSignal, relayTargets, bindPhoneMedia}
}
