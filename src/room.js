export function connectRoom(role, room, onMessage, onState, token, create = false) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const query = new URLSearchParams({role})
  if (room) query.set('room', room)
  if (token) query.set('token', token)
  if (create) query.set('create', '1')
  const ws = new WebSocket(`${protocol}//${location.host}/ws?${query}`)
  ws.onopen = () => onState('connected')
  ws.onclose = () => onState('disconnected')
  ws.onerror = () => onState('error')
  ws.onmessage = event => {
    try { onMessage(JSON.parse(event.data)) } catch (error) { console.warn('Invalid room message', error) }
  }
  return {
    send(message) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)) },
    close() { ws.close() },
  }
}

export function createPeer(sendSignal, onTrack, onConnection, iceServers = [{urls: 'stun:stun.l.google.com:19302'}]) {
  const pc = new RTCPeerConnection({iceServers})
  const pendingIce = []
  pc.onicecandidate = event => {
    if (event.candidate) sendSignal({candidate: event.candidate})
  }
  pc.ontrack = event => onTrack(event.streams[0], event.track)
  pc.onconnectionstatechange = () => onConnection(pc.connectionState)
  return {
    pc,
    addStream(stream) { stream.getTracks().forEach(track => pc.addTrack(track, stream)) },
    async offer() {
      await pc.setLocalDescription(await pc.createOffer())
      sendSignal({description: pc.localDescription})
    },
    async receive(signal) {
      if (signal.description) {
        await pc.setRemoteDescription(signal.description)
        for (const candidate of pendingIce.splice(0)) await pc.addIceCandidate(candidate)
        if (signal.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer())
          sendSignal({description: pc.localDescription})
        }
      } else if (signal.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(signal.candidate)
        else pendingIce.push(signal.candidate)
      }
    },
    close() { pc.close() },
  }
}
