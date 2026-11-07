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
    retryButton.classList.toggle('hidden', ![...connections.values()].some(c => c.failed))
    retryButton.disabled = false
  }
  function waitForMedia(c) {
    clearTimeout(c.waitTimer); c.failed = false; updateRetry()
    c.waitTimer = setTimeout(() => {
      c.failed = true; updateRetry()
      shared.status('有人的画面和声音没接上，请点“重新连接”再试')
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
    shared.status('正在重新连接画面和声音…')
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
  function closeConnection(c) {
    clearTimeout(c.voiceOnlyTimer); clearTimeout(c.waitTimer)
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
    updateRetry()
  }
  function stopMedia() {
    resetConnection()
    shared.$('audio-status').textContent = '麦克风已关闭'
    shared.mediaEpoch++; shared.micPromise = null
    shared.pill('相机已关闭')
    shared.running = false; shared.mode = null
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
    shared.$('audio-status').textContent = '正在打开麦克风…'
    shared.micPromise = (async () => {
      try {
        const acquired = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})
        if (epoch !== shared.mediaEpoch || shared.terminalMessage) { acquired.getTracks().forEach(track => track.stop()); return }
        shared.micStream = acquired
        shared.$('mute-phone').disabled = false
        shared.$('retry-mic-phone').classList.add('hidden')
        shared.$('audio-status').textContent = '麦克风已开启'
        for (const c of connections.values()) if (c.peer) { c.peer.addStream(acquired); offer(c) }
      } catch {
        if (epoch !== shared.mediaEpoch) return
        shared.$('retry-mic-phone').classList.remove('hidden')
        shared.$('audio-status').textContent = '没能打开麦克风。请在浏览器里允许使用麦克风，再点“开启麦克风”'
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
        if (connections.get(c.id) === c && c.peer === peer) shared.$('audio-status').textContent = '声音还没播放，请点一下屏幕再试'
      })
    }, state => {
      if (connections.get(c.id) !== c || c.peer !== peer) return
      if (state === 'connected') {
        clearTimeout(c.waitTimer); c.failed = false; updateRetry()
        shared.status('对方已看到你的画面，可以开始标注了')
      } else if (state === 'failed') { clearTimeout(c.waitTimer); c.failed = true; updateRetry() }
      else if (state === 'disconnected') waitForMedia(c)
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
    return [...connections.values()].filter(c => !videoAvailable || c.peer?.pc.connectionState !== 'connected').map(c => c.id)
  }
  function bindPhoneMedia() {
    document.addEventListener('pointerdown', () => {
      for (const {remoteAudio: audio} of connections.values()) if (audio.srcObject && audio.paused) audio.play().catch(() => {})
    }, {passive: true})
  }
  return {stopMedia, resetConnection, acquireMicrophone, startPeer, shareStream, approveViewer, readyViewer, receiveSignal, relayTargets, bindPhoneMedia}
}
