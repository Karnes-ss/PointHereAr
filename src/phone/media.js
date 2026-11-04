import {MSG} from '../protocol.js'
import {createPeer, mediaRetry} from '../room.js'

export function createPhoneMedia(shared) {
  const connection = shared.connection = {peer: undefined, mediaId: null, helperReady: false, voiceOnlyTimer: undefined}
  shared.stream = undefined
  shared.micStream = undefined
  shared.micPromise = null
  shared.mediaEpoch = 0
  shared.retryMedia = mediaRetry(shared.$('retry-media-phone'), () => {
    if (!shared.approved) return shared.retryMedia.clear()
    shared.status('正在重新连接画面和声音…')
    shared.send({type: MSG.MEDIA_RETRY})
  }, () => shared.status('画面和声音没接上，请点“重新连接”再试'))

  function stopMedia() {
    shared.retryMedia.clear()
    shared.$('audio-status').textContent = '麦克风已关闭'
    shared.mediaEpoch++
    shared.pill('相机已关闭')
    shared.approved = false; connection.helperReady = false; shared.running = false; shared.mode = null
    connection.peer?.close(); connection.peer = null
    shared.micStream?.getTracks().forEach(track => track.stop())
    shared.stream?.getTracks().forEach(track => track.stop())
    try { window.XR8?.stop?.() } catch {}
    shared.$('remote-audio').srcObject = null
  }

  function resetConnection() {
    shared.retryMedia.clear()
    shared.approved = false; connection.helperReady = false
    connection.peer?.close(); connection.peer = null
    clearTimeout(shared.pendingFreeze?.timeout); shared.pendingFreeze = null; shared.frozen = null
    clearTimeout(shared.annotationRecoveryTimer); shared.annotationRecoveryTimer = null; shared.pendingAnnotations = []
    shared.$('freeze-banner').classList.add('hidden')
    shared.$('join-request').classList.add('hidden')
    shared.$('remote-audio').srcObject = null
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
        if (connection.peer) {
          connection.peer.addStream(shared.micStream)
          connection.peer.offer().catch(error => { console.warn(error); shared.status('语音没接上，请稍后再点“开启麦克风”') })
        }
      } catch {
        if (epoch !== shared.mediaEpoch) return
        shared.$('retry-mic-phone').classList.remove('hidden')
        shared.$('audio-status').textContent = '没能打开麦克风。请在浏览器里允许使用麦克风，再点“开启麦克风”'
      } finally { if (epoch === shared.mediaEpoch) shared.micPromise = null }
    })()
    return shared.micPromise
  }

  function playRemoteAudio(incoming, track) {
    if (track.kind !== 'audio') return
    const audio = shared.$('remote-audio')
    audio.srcObject = incoming || new MediaStream([track])
    audio.play().catch(() => { shared.$('audio-status').textContent = '声音还没播放，请点一下屏幕再试' })
  }

  function startPeer(allowVoiceOnly = false) {
    if (shared.forceRelay || !shared.approved || !connection.helperReady || connection.peer || !shared.running) return
    if (!shared.stream && !allowVoiceOnly) {
      if (!connection.voiceOnlyTimer) connection.voiceOnlyTimer = setTimeout(() => { connection.voiceOnlyTimer = null; shared.startPeer(true) }, 2000)
      return
    }
    clearTimeout(connection.voiceOnlyTimer); connection.voiceOnlyTimer = null
    if (!shared.stream && !shared.micStream) return shared.status('网络不太好，画面会卡一些，但对方仍可以标注')
    const id = connection.mediaId
    connection.peer = createPeer(signal => shared.send({type: MSG.SIGNAL, signal, mediaId: id}), shared.playRemoteAudio, state => {
      shared.retryMedia.connection(state)
      if (state === 'connected') shared.status(shared.pendingFreeze ? '画面和声音已接通，对方正在标注，请先别动手机' : '对方已看到你的画面，可以开始标注了')

    }, shared.iceServers)
    if (shared.stream) connection.peer.addStream(shared.stream)
    if (shared.micStream) connection.peer.addStream(shared.micStream)
    const current = connection.peer
    connection.peer.offer().catch(error => { if (connection.peer !== current) return; console.warn(error); shared.retryMedia.connection('failed') })
  }

  function bindPhoneMedia() {
    document.addEventListener('pointerdown', () => {
      const audio = shared.$('remote-audio')
      if (audio.srcObject && audio.paused) audio.play().catch(() => {})
    }, {passive: true})
  }

  return {stopMedia, resetConnection, acquireMicrophone, playRemoteAudio, startPeer, bindPhoneMedia}
}
