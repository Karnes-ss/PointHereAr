import {MSG} from '../../shared/protocol.js'
import {createPeer, mediaRetry} from '../shared/room.js'

export function createExpertMedia(shared) {
  shared.peer = undefined
  shared.micStream = undefined
  shared.rtcConnected = false
  shared.mediaId = null
  shared.micPromise = null
  shared.mediaEpoch = 0
  shared.approvalEpoch = 0
  shared.retryMedia = mediaRetry(shared.$('retry-media-expert'), restartMedia, () => shared.status('Video and sound didn’t connect. Click “Reconnect” to try again'))
  let resume

  function cancelVideoResume() {
    if (!resume) return
    clearTimeout(resume.timer)
    if (resume.frame != null) resume.video.cancelVideoFrameCallback?.(resume.frame)
    resume = null
  }

  function hasLiveTrack(video) {
    return video.srcObject?.getVideoTracks().some(track => track.readyState === 'live' && !track.muted)
  }

  // A hidden player can stall even while ICE stays connected.
  function resumeVideo() {
    cancelVideoResume()
    const video = shared.$('live-video'), stream = video.srcObject, peer = shared.peer
    if (!shared.approved || !shared.rtcConnected || !stream || !peer || shared.frozen || shared.freezeWanted) return
    const check = resume = {video}
    function watch(rebound) {
      if (document.hidden) return // visibilitychange will re-arm the check
      if (video.paused || rebound) video.play().catch(() => {}) // the timeout also covers a rejected play()
      const progress = () => video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime
      const before = video.requestVideoFrameCallback ? null : progress()
      if (video.requestVideoFrameCallback) {
        // Revealing the player can present the old buffered frame once.
        check.frame = video.requestVideoFrameCallback(() => {
          if (resume !== check) return
          check.frame = video.requestVideoFrameCallback(() => {
            if (resume === check && !video.paused && hasLiveTrack(video)) cancelVideoResume()
          })
        })
      }
      check.timer = setTimeout(() => {
        if (resume !== check) return
        if (check.frame != null) video.cancelVideoFrameCallback?.(check.frame)
        check.frame = null
        if (shared.peer !== peer || video.srcObject !== stream || !shared.approved || !shared.rtcConnected ||
          shared.frozen || shared.freezeWanted || peer.pc.connectionState !== 'connected') return cancelVideoResume()
        if (document.hidden) return
        if (before != null && !video.paused && hasLiveTrack(video) && progress() > before) return cancelVideoResume()
        if (!rebound && hasLiveTrack(video)) {
          // Reset only the video element. Leave audio and the peer intact.
          video.srcObject = stream
          return watch(true)
        }
        cancelVideoResume()
        // Reuse the microphone and its mute state.
        shared.status('Resuming video…')
        reconnectPeer()
      }, rebound ? 2000 : 1200)
    }
    watch(false)
  }

  function stopMedia() {
    cancelVideoResume()
    shared.retryMedia.clear()
    shared.stopVoicePeers()
    shared.$('audio-status').textContent = 'Microphone off'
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
    shared.$('audio-status').textContent = 'Turning on microphone…'
    shared.micPromise = (async () => {
      try {
        const acquired = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})
        if (epoch !== shared.mediaEpoch || shared.terminalMessage) { acquired.getTracks().forEach(track => track.stop()); return }
        shared.micStream = acquired
        await shared.updateVoiceMicrophone()
        if (epoch !== shared.mediaEpoch || shared.terminalMessage) return
        shared.$('mute-expert').disabled = false
        shared.$('enable-mic-expert').classList.add('hidden')
        shared.$('audio-status').textContent = 'Microphone on'
        if (shared.peer) {
          shared.peer.addStream(shared.micStream)
          shared.peer.offer().catch(error => { console.warn(error); shared.status('Audio didn’t connect. Click “Join audio” again later') })
        }
      } catch {
        if (epoch !== shared.mediaEpoch) return
        shared.$('enable-mic-expert').classList.remove('hidden')
        shared.$('audio-status').textContent = 'Couldn’t turn on the microphone. Allow microphone access in the browser, then click “Join audio”'
      } finally { if (epoch === shared.mediaEpoch) shared.micPromise = null }
    })()
    return shared.micPromise
  }

  function showConnectedVideo() {
    const video = shared.$('live-video')
    if (!shared.approved || shared.peer?.pc.connectionState !== 'connected' || video.readyState < 2 || !video.videoWidth || !hasLiveTrack(video)) return false
    const wasConnected = shared.rtcConnected
    shared.rtcConnected = true
    shared.$('relay-frame').classList.add('hidden')
    shared.$('empty-state').classList.add('hidden')
    if (!shared.frozen && !shared.freezeWanted) {
      video.classList.remove('hidden')
      shared.$('video-status').textContent = 'Live'
      if (!wasConnected) shared.status('You’re connected. Click “Freeze” to point at something')
    }
    return true
  }

  function newPeer() {
    cancelVideoResume()
    shared.peer?.close()
    shared.retryMedia.begin()
    shared.rtcConnected = false
    const id = shared.mediaId = crypto.randomUUID()
    shared.peer = createPeer(signal => shared.send({type: MSG.SIGNAL, signal, mediaId: id}), (stream, track) => {
      if (track.kind === 'audio') {
        const audio = shared.$('remote-audio')
        audio.srcObject = stream || new MediaStream([track])
        audio.play().catch(() => { shared.$('audio-status').classList.remove('hidden'); shared.$('audio-status').textContent = 'Sound isn’t playing yet. Click the page to start it' })
      } else if (track.kind === 'video') {
        shared.$('live-video').srcObject = stream || new MediaStream([track])
        track.onunmute = () => { if (shared.mediaId === id) shared.showConnectedVideo() }
        shared.$('live-video').play().catch(() => {})
        shared.$('empty-state').classList.add('hidden')
        if (!shared.frozen && !shared.freezeWanted) shared.status('Connecting video and sound…')
        shared.showConnectedVideo()
      }
    }, connection => {
      shared.retryMedia.connection(connection)
      if (connection === 'connected') {
        if (!shared.showConnectedVideo() && !shared.frozen && !shared.freezeWanted) {
          shared.$('video-status').textContent = 'Waiting for their video'
          shared.status('Connected, waiting for video')
        }
      }
      if (connection === 'failed' || connection === 'disconnected') {
        cancelVideoResume()
        shared.rtcConnected = false
        if (!shared.frozen) { shared.$('live-video').classList.add('hidden'); shared.$('video-status').textContent = 'Video not connected yet' }
      }
    }, shared.iceServers)
    if (shared.micStream) shared.peer.addStream(shared.micStream)
  }

  async function restartMedia() {
    cancelVideoResume()
    if (!shared.approved) return shared.retryMedia.clear()
    const approval = ++shared.approvalEpoch
    shared.status('Reconnecting video and sound…')
    await shared.acquireMicrophone()
    if (!shared.approved || approval !== shared.approvalEpoch) return
    shared.rtcConnected = false
    shared.showLive()
    reconnectPeer()
  }

  function reconnectPeer() {
    shared.$('live-video').srcObject = null
    shared.$('remote-audio').srcObject = null
    shared.newPeer()
    shared.send({type: MSG.MEDIA_READY, mediaId: shared.mediaId})
  }

  function bindExpertMedia() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && resume) resumeVideo()
    })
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
      shared.$('mute-expert').textContent = track.enabled ? 'Mute' : 'Unmute'
      shared.$('audio-status').textContent = track.enabled ? 'Microphone on' : 'You’re muted'
    }
    shared.$('enable-mic-expert').onclick = shared.acquireMicrophone
    shared.$('enable-mic-expert').disabled = false
  }

  function receiveFallbackFrame(msg) {
    if (shared.rtcConnected && hasLiveTrack(shared.$('live-video'))) return
    cancelVideoResume()
    shared.rtcConnected = false
    shared.$('relay-frame').src = msg.image
    shared.$('empty-state').classList.add('hidden')
    if (!shared.frozen) shared.$('video-status').textContent = 'Slow connection, video may be choppy'
    if (!shared.frozen) {
      shared.$('live-video').classList.add('hidden')
      shared.$('relay-frame').classList.remove('hidden')
    }
  }

  return {receiveFallbackFrame, stopMedia, acquireMicrophone, showConnectedVideo, resumeVideo, cancelVideoResume, newPeer, restartMedia, bindExpertMedia}
}
