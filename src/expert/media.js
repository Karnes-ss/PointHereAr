import {MSG} from '../protocol.js'
import {createPeer, mediaRetry} from '../room.js'

export function createExpertMedia(shared) {
  shared.peer = undefined
  shared.micStream = undefined
  shared.rtcConnected = false
  shared.mediaId = null
  shared.micPromise = null
  shared.mediaEpoch = 0
  shared.approvalEpoch = 0
  shared.retryMedia = mediaRetry(shared.$('retry-media-expert'), restartMedia, () => shared.status('画面和声音没接上，请点“重新连接”再试'))

  function stopMedia() {
    shared.retryMedia.clear()
    shared.stopVoicePeers()
    shared.$('audio-status').textContent = '麦克风已关闭'
    shared.mediaEpoch++; shared.approvalEpoch++
    shared.peer?.close(); shared.peer = null; shared.rtcConnected = false
    shared.micStream?.getTracks().forEach(track => track.stop()); shared.micStream = null; shared.micPromise = null
    shared.$('remote-audio').srcObject = null
    shared.$('live-video').srcObject = null
    shared.$('mute-expert').disabled = true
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
        await shared.updateVoiceMicrophone()
        shared.$('mute-expert').disabled = false
        shared.$('enable-mic-expert').classList.add('hidden')
        shared.$('audio-status').textContent = '麦克风已开启'
        if (shared.peer) {
          shared.peer.addStream(shared.micStream)
          shared.peer.offer().catch(error => { console.warn(error); shared.status('语音没接上，请稍后再点“开启语音”') })
        }
      } catch {
        if (epoch !== shared.mediaEpoch) return
        shared.$('enable-mic-expert').classList.remove('hidden')
        shared.$('audio-status').textContent = '没能打开麦克风。请在浏览器里允许使用麦克风，再点“开启语音”'
      } finally { if (epoch === shared.mediaEpoch) shared.micPromise = null }
    })()
    return shared.micPromise
  }

  function showConnectedVideo() {
    const video = shared.$('live-video')
    if (!shared.approved || shared.peer?.pc.connectionState !== 'connected' || video.readyState < 2 || !video.videoWidth || !video.srcObject?.getVideoTracks().some(track => track.readyState === 'live')) return false
    shared.rtcConnected = true
    shared.$('relay-frame').classList.add('hidden')
    shared.$('empty-state').classList.add('hidden')
    if (!shared.frozen && !shared.freezeWanted) {
      video.classList.remove('hidden')
      shared.$('video-status').textContent = '实时画面'
      shared.status('已看到对方的画面。需要指位置时，点“暂停画面”')
    }
    return true
  }

  function newPeer() {
    shared.peer?.close()
    shared.retryMedia.begin()
    shared.rtcConnected = false
    const id = shared.mediaId = crypto.randomUUID()
    shared.peer = createPeer(signal => shared.send({type: MSG.SIGNAL, signal, mediaId: id}), (stream, track) => {
      if (track.kind === 'audio') {
        const audio = shared.$('remote-audio')
        audio.srcObject = stream || new MediaStream([track])
        audio.play().catch(() => { shared.$('audio-status').classList.remove('hidden'); shared.$('audio-status').textContent = '声音还没播放，请点一下页面再试' })
      } else if (track.kind === 'video') {
        shared.$('live-video').srcObject = stream || new MediaStream([track])
        shared.$('live-video').play().catch(() => {})
        shared.$('empty-state').classList.add('hidden')
        if (!shared.frozen && !shared.freezeWanted) shared.status('正在接通对方的画面和声音…')
        shared.showConnectedVideo()
      }
    }, connection => {
      shared.retryMedia.connection(connection)
      if (connection === 'connected') {
        if (!shared.showConnectedVideo() && !shared.frozen && !shared.freezeWanted) {
          shared.$('video-status').textContent = '正在等对方的画面'
          shared.status('对方已经连上，正在等画面')
        }
      }
      if (connection === 'failed' || connection === 'disconnected') {
        shared.rtcConnected = false
        if (!shared.frozen) { shared.$('live-video').classList.add('hidden'); shared.$('video-status').textContent = '画面暂时没接上' }
      }
    }, shared.iceServers)
    if (shared.micStream) shared.peer.addStream(shared.micStream)
  }

  async function restartMedia() {
    if (!shared.approved) return shared.retryMedia.clear()
    const approval = ++shared.approvalEpoch
    shared.status('正在重新连接画面和声音…')
    await shared.acquireMicrophone()
    if (!shared.approved || approval !== shared.approvalEpoch) return
    shared.rtcConnected = false
    shared.$('live-video').srcObject = null
    shared.$('remote-audio').srcObject = null
    shared.showLive()
    shared.newPeer()
    shared.send({type: MSG.MEDIA_READY, mediaId: shared.mediaId})
  }

  function bindExpertMedia() {
    document.addEventListener('pointerdown', () => {
      const audio = shared.$('remote-audio')
      if (audio.srcObject && audio.paused) audio.play().catch(() => {})
    }, {passive: true})
    shared.$('live-video').addEventListener('loadeddata', shared.showConnectedVideo)
    shared.$('live-video').addEventListener('playing', shared.showConnectedVideo)
    shared.$('mute-expert').onclick = () => {
      const track = shared.micStream?.getAudioTracks()[0]
      if (!track) return
      track.enabled = !track.enabled
      shared.$('mute-expert').textContent = track.enabled ? '静音' : '取消静音'
      shared.$('audio-status').textContent = track.enabled ? '麦克风已开启' : '你已静音'
    }
    shared.$('enable-mic-expert').onclick = shared.acquireMicrophone
    shared.$('enable-mic-expert').disabled = false
  }

  function receiveFallbackFrame(msg) {
    if (shared.rtcConnected) return
    shared.$('relay-frame').src = msg.image
    shared.$('empty-state').classList.add('hidden')
    if (!shared.frozen) shared.$('video-status').textContent = '网络较慢，画面会卡一些'
    if (!shared.frozen) {
      shared.$('live-video').classList.add('hidden')
      shared.$('relay-frame').classList.remove('hidden')
    }
  }

  return {receiveFallbackFrame, stopMedia, acquireMicrophone, showConnectedVideo, newPeer, restartMedia, bindExpertMedia}
}
