import {MSG} from './protocol.js'
export function connectRoom(role, room, onMessage, onState, token, create = false, name = '') {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  let ws, stopped = false, deadline = null, attempt = 0, windowMs = 5 * 60_000
  let retryTimer, countdownTimer, heartbeatTimer, lastSeen = 0
  function clearTimers() {
    clearTimeout(retryTimer); clearInterval(countdownTimer); clearInterval(heartbeatTimer)
  }
  function close() {
    stopped = true
    clearTimers()
    window.removeEventListener('offline', offline)
    window.removeEventListener('online', online)
    window.removeEventListener('pagehide', close)
    ws?.close()
  }
  function expired() { close(); onState('expired') }
  function tick() {
    if (Date.now() >= deadline) return expired()
    onState('reconnecting', {deadline, remainingMs: deadline - Date.now()})
  }
  function retry() {
    if (stopped) return
    deadline ||= Date.now() + windowMs
    if (!countdownTimer) countdownTimer = setInterval(tick, 1000)
    tick()
    if (stopped) return
    retryTimer = setTimeout(open, Math.min(1000 * 2 ** attempt++, 15_000, deadline - Date.now()))
  }
  function open() {
    if (stopped) return
    if (deadline && Date.now() >= deadline) return expired()
    const query = new URLSearchParams({role})
    if (room) query.set('room', room)
    if (token) query.set('token', token)
    if (create) query.set('create', '1')
    if (name) query.set('name', name)
    const socket = ws = new WebSocket(`${protocol}//${location.host}/ws?${query}`)
    socket.onopen = () => {
      if (socket !== ws || stopped) return socket.close()
      lastSeen = Date.now()
      heartbeatTimer = setInterval(() => {
        if (Date.now() - lastSeen > 25_000) socket.close()
        else if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: MSG.PING}))
      }, 10_000)
    }
    socket.onclose = () => {
      if (socket !== ws || stopped) return
      clearInterval(heartbeatTimer)
      retry()
    }
    socket.onerror = () => socket.close()
    socket.onmessage = event => {
      if (socket !== ws || stopped) return
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') return
      lastSeen = Date.now()
      if (message.type === MSG.PONG) return
      const recovering = deadline !== null
      if (message.type === MSG.JOINED) {
        if (deadline && Date.now() >= deadline) return expired()
        room = message.room; token = message.token; create = false
        windowMs = message.reconnectWindowMs || windowMs
        deadline = null; attempt = 0
        clearTimeout(retryTimer); clearInterval(countdownTimer); countdownTimer = null
        onState(recovering ? 'reconnected' : 'connected')
      }
      if ([MSG.ENDED, MSG.REJECTED, MSG.ERROR].includes(message.type)) close()
      try { Promise.resolve(onMessage(message)).catch(error => console.warn('Room message failed', error)) }
      catch (error) { console.warn('Room message failed', error) }
      if (recovering && message.type === MSG.ERROR) onState('expired')
    }
  }
  function offline() { ws?.close() }
  function online() {
    if (stopped || !deadline) return
    clearTimeout(retryTimer)
    if (ws?.readyState === WebSocket.CLOSED) open()
  }
  window.addEventListener('offline', offline)
  window.addEventListener('online', online)
  window.addEventListener('pagehide', close)
  open()
  function canSendPreview() {
    return !stopped && ws.readyState === WebSocket.OPEN && !ws.bufferedAmount
  }
  return {
    canSendPreview,
    send(message) {
      // Preview frames expire quickly; keep the queue available for controls.
      if (message.type === MSG.FALLBACK_FRAME && !canSendPreview()) return
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
    },
    close,
  }
}

export function connectionNotice(element) {
  let timer, hideTimer, waiting = false
  function clear() { clearInterval(timer); clearTimeout(hideTimer); element.classList.add('hidden'); waiting = false }
  function failed(text = 'Couldn’t reconnect. Please create a new room') {
    clear()
    element.textContent = text
    element.classList.remove('hidden')
  }
  // The default wording is for this page's own network; the other side's absence passes its own words
  function wait(deadline, label = 'Connection lost. Reconnecting…', expiredText) {
    clear(); waiting = true
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      if (!seconds) return failed(expiredText)
      element.textContent = `${label} (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} left)`
      element.classList.remove('hidden')
    }
    timer = setInterval(tick, 1000); tick()
  }
  function recovered() {
    if (!waiting) return
    clear()
    element.textContent = 'Reconnected'
    element.classList.remove('hidden')
    hideTimer = setTimeout(clear, 4000)
  }
  return {
    wait, recovered, clear, failed,
    state(state, details) {
      if (state === 'reconnecting') wait(details.deadline)
      if (state === 'reconnected') recovered()
      if (state === 'expired') failed()
    },
  }
}

export function mediaRetry(button, retry, waiting) {
  let timer
  function clear() {
    clearTimeout(timer)
    button.classList.add('hidden')
    button.disabled = false
  }
  function failed() {
    clearTimeout(timer)
    button.disabled = false
    button.classList.remove('hidden')
    waiting()
  }
  function begin() { clear(); timer = setTimeout(failed, 15_000) }
  button.onclick = () => { begin(); Promise.resolve().then(retry).catch(failed) }
  return {
    begin, clear,
    connection(state) {
      if (state === 'connected') clear()
      else if (state === 'failed') failed()
      else if (state === 'disconnected') begin()
    },
  }
}

// ?turn-only=1 sends all media through the TURN relay, to check the relay itself. Read once at
// load, before the pages rewrite their address.
const relayOnly = new URLSearchParams(globalThis.location?.search).get('turn-only') === '1'

export function createPeer(sendSignal, onTrack, onConnection, iceServers = [{urls: 'stun:stun.l.google.com:19302'}], beforeAnswer = () => {}) {
  const pc = new RTCPeerConnection({iceServers, ...(relayOnly ? {iceTransportPolicy: 'relay'} : {})})
  const pendingIce = []
  let closed = false
  pc.onicecandidate = event => {
    if (event.candidate) sendSignal({candidate: event.candidate})
  }
  pc.ontrack = event => onTrack(event.streams[0], event.track)
  pc.onconnectionstatechange = () => onConnection(pc.connectionState)
  return {
    pc,
    addStream(stream) { if (!closed) stream.getTracks().forEach(track => pc.addTrack(track, stream)) },
    // {iceRestart: true} looks for a new network path on the same connection
    async offer(options) {
      if (closed) return
      try {
        const offer = await pc.createOffer(options)
        if (closed) return
        await pc.setLocalDescription(offer)
        if (!closed) sendSignal({description: pc.localDescription})
      } catch (error) { if (!closed) throw error }
    },
    async receive(signal) {
      if (closed) return
      try {
        if (signal.description) {
          await pc.setRemoteDescription(signal.description)
          if (closed) return
          for (const candidate of pendingIce.splice(0)) {
            await pc.addIceCandidate(candidate)
            if (closed) return
          }
          if (signal.description.type === 'offer') {
            await beforeAnswer(pc)
            if (closed) return
            const answer = await pc.createAnswer()
            if (closed) return
            await pc.setLocalDescription(answer)
            if (!closed) sendSignal({description: pc.localDescription})
          }
        } else if (signal.candidate) {
          if (pc.remoteDescription) await pc.addIceCandidate(signal.candidate)
          else pendingIce.push(signal.candidate)
        }
      } catch (error) { if (!closed) throw error }
    },
    close() {
      closed = true
      pc.onconnectionstatechange = null; pc.ontrack = null; pc.onicecandidate = null
      pc.close()
    },
  }
}
