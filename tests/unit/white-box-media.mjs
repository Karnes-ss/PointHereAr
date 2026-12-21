import test from 'node:test'
import assert from 'node:assert/strict'
import {createPhoneMedia} from '../../src/client/phone/media.js'
import {createExpertMedia} from '../../src/client/expert/media.js'
import {createExpertVoice} from '../../src/client/expert/voice.js'
import {clock, replaceGlobal, element, deferred} from '../helpers/white-box.mjs'

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
function fixture(t) {
  const time = clock(t), nodes = new Map(), sent = [], pcs = []
  const documentEvents = {}, windowEvents = {}
  const node = () => ({...element(), dataset: {}, isConnected: true, events: {}, setAttribute() {},
    addEventListener(name, fn) { this.events[name] = fn },
    play: async () => {}, pause() {}, remove() { this.removed = true }})
  replaceGlobal(t, 'document', {createElement: node, body: {append() {}}, querySelector: () => ({append() {}}),
    addEventListener: (name, fn) => { documentEvents[name] = fn }})
  replaceGlobal(t, 'window', {addEventListener: (name, fn) => { windowEvents[name] = fn }})
  replaceGlobal(t, 'MediaStream', class {
    constructor(tracks) { this.tracks = tracks }
    getTracks() { return this.tracks }
    getVideoTracks() { return this.tracks.filter(t => t.kind === 'video') }
  })
  replaceGlobal(t, 'navigator', {mediaDevices: {getUserMedia: async () => { throw new Error('denied') }}})
  replaceGlobal(t, 'RTCPeerConnection', class {
    connectionState = 'new'; signalingState = 'stable'; ice = []; offers = []; tracks = []; closed = false
    sender = {replaceTrack: async track => { this.track = track }}
    constructor() { pcs.push(this) }
    addTrack(track) { this.tracks.push(track) }
    addTransceiver() { return {sender: this.sender} }
    getTransceivers() { return [{receiver: {track: {kind: 'audio'}}, sender: this.sender}] }
    async createOffer(options) { this.offers.push(options); return {type: 'offer'} }
    async createAnswer() { return {type: 'answer'} }
    async setLocalDescription(value) { this.localDescription = value }
    async setRemoteDescription(value) { this.remoteDescription = value }
    async addIceCandidate(value) { this.ice.push(value) }
    close() { this.closed = true }
  })
  const shared = {$: id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id) }, send: msg => sent.push(msg),
    status() {}, pill() {}, discardFreeze() {}, clearJoinRequests() {}, stopVoicePeers() {}, updateVoiceMicrophone: async () => {},
    renderMembers() {}, showLive() {}, running: true, approved: true, iceServers: []}
  return {shared, time, nodes, sent, pcs, documentEvents, windowEvents}
}

for (const side of ['phone', 'expert']) test(`WM01/${side}: microphone refusal, concurrent requests and late grant after stop`, async t => {
  const f = fixture(t), s = f.shared
  const media = side === 'phone' ? createPhoneMedia(s) : createExpertMedia(s)
  await media.acquireMicrophone()
  assert.match(s.$('audio-status').textContent, /Couldn’t/)
  const grant = deferred(); let requests = 0, stopped = 0
  navigator.mediaDevices.getUserMedia = () => { requests++; return grant.promise }
  const first = media.acquireMicrophone(), second = media.acquireMicrophone()
  assert.equal(requests, 1)
  media.stopMedia()
  grant.resolve({getTracks: () => [{stop: () => stopped++}]})
  await Promise.all([first, second])
  assert.equal(stopped, 1); assert.equal(s.micStream, null)
  assert.equal(s.$('audio-status').textContent, 'Microphone off')
})

test('WM02: phone replaces one peer, rejects stale signals, retries offer failure and closes all', async t => {
  const f = fixture(t), s = f.shared, media = createPhoneMedia(s)
  s.stream = {getTracks: () => [{kind: 'video'}], getVideoTracks: () => [{readyState: 'live'}]}
  for (const id of ['A', 'B']) { media.approveViewer({participantId: id, iceServers: []}); media.readyViewer({from: id, mediaId: 'one'}) }
  await flush()
  const old = s.connections.get('A').peer.pc, b = s.connections.get('B').peer.pc
  media.readyViewer({from: 'A', mediaId: 'two'})
  await media.receiveSignal({from: 'A', mediaId: 'one', signal: {description: {type: 'answer'}}})
  assert.equal(old.closed, true); assert.equal(b.closed, false)
  const current = s.connections.get('A').peer.pc
  assert.equal(current.remoteDescription, undefined)
  await media.receiveSignal({from: 'A', mediaId: 'two', signal: {description: {type: 'answer'}}})
  assert.equal(current.remoteDescription.type, 'answer')
  current.connectionState = 'connected'; current.onconnectionstatechange()
  assert.deepEqual(media.relayTargets(), ['B'])
  s.frozen = {owner: 'B'}
  assert.deepEqual(media.relayTargets(), [])
  current.connectionState = 'disconnected'
  assert.deepEqual(media.relayTargets(), ['A'])
  s.frozen = null
  assert.deepEqual(media.relayTargets(), ['A', 'B'])
  current.connectionState = 'connected'
  b.createOffer = async () => { throw new Error('offer failure') }
  t.mock.method(console, 'warn', () => {})
  media.shareStream(); await flush()
  assert.equal(s.connections.get('B').failed, true)
  s.$('retry-media-phone').onclick()
  assert.deepEqual(f.sent.filter(m => m.type === 'media-retry').map(m => m.to), ['B'])
  media.resetConnection('A'); assert.equal(s.connections.size, 1)
  media.resetConnection(); assert.equal(s.connections.size, 0)
  assert.equal(f.time.timers.size, 0)
})

test('WM03: approval epoch discards restart after stop and permits a fresh restart', async t => {
  const f = fixture(t), s = f.shared, media = createExpertMedia(s)
  Object.assign(s, media)
  const pending = deferred(); s.acquireMicrophone = () => pending.promise
  const restart = media.restartMedia()
  media.stopMedia(); pending.resolve(); await restart
  assert.equal(f.pcs.length, 0); assert.equal(f.sent.length, 0)
  s.acquireMicrophone = async () => {}; s.approved = true
  await media.restartMedia()
  assert.equal(f.pcs.length, 1); assert.equal(f.sent.at(-1).type, 'media-ready')
  media.stopMedia(); assert.equal(f.time.timers.size, 0)
})

test('WM04: expert video guards and frozen/fallback display paths', t => {
  const f = fixture(t), s = f.shared, media = createExpertMedia(s)
  const video = s.$('live-video')
  s.peer = {pc: {connectionState: 'connected'}, close() {}}
  Object.assign(video, {readyState: 2, videoWidth: 640, srcObject: {getVideoTracks: () => [{readyState: 'live'}]}})
  for (const [key, bad] of [['readyState', 1], ['videoWidth', 0]]) {
    const saved = video[key]; video[key] = bad; assert.equal(media.showConnectedVideo(), false); video[key] = saved
  }
  s.approved = false; assert.equal(media.showConnectedVideo(), false); s.approved = true
  s.frozen = {}; assert.equal(media.showConnectedVideo(), true)
  media.receiveFallbackFrame({image: 'ignored'}); assert.equal(s.$('relay-frame').src, undefined)
  s.rtcConnected = false; media.receiveFallbackFrame({image: 'frozen'})
  assert.equal(s.$('relay-frame').src, 'frozen')
  s.frozen = null; media.receiveFallbackFrame({image: 'live'})
  assert.equal(s.$('live-video').classList.contains('hidden'), true)
  assert.equal(s.$('relay-frame').classList.contains('hidden'), false)
  media.stopMedia()
})

function liveViewer(t) {
  const f = fixture(t), s = f.shared
  Object.assign(s, createExpertMedia(s))
  const track = {kind: 'video', readyState: 'live', muted: false}
  const video = s.$('live-video')
  Object.assign(video, {readyState: 4, videoWidth: 640, currentTime: 1, paused: false,
    srcObject: new MediaStream([track]), play: t.mock.fn(async () => { video.paused = false })})
  s.peer = {pc: {connectionState: 'connected'}, close() {}}
  s.showConnectedVideo()
  return {...f, s, video, track}
}

test('WM13: resume plays immediately, ignores a single buffered paint and cancels stale checks', t => {
  const {s, video, time, pcs} = liveViewer(t)
  const frames = []
  video.requestVideoFrameCallback = cb => frames.push(cb)
  video.cancelVideoFrameCallback = t.mock.fn()
  video.paused = true
  s.resumeVideo()
  assert.equal(video.paused, false)
  frames[0]()
  assert.equal(time.timers.size, 1)
  s.cancelVideoResume()
  assert.equal(video.cancelVideoFrameCallback.mock.calls[0].arguments[0], 2)
  s.resumeVideo()
  frames[1]() // callback already queued before the user froze again
  assert.equal(time.timers.size, 1)
  frames[2](); frames[3]()
  assert.equal(time.timers.size, 0)
  time.advance(5000)
  assert.equal(video.play.mock.callCount(), 1)
  assert.equal(pcs.length, 0)
})

test('WM14: try the same stream before one bounded reconnect without a microphone prompt', t => {
  const {s, video, time, pcs, sent} = liveViewer(t), stream = video.srcObject
  navigator.mediaDevices.getUserMedia = t.mock.fn()
  s.resumeVideo()
  time.advance(1199); assert.equal(video.play.mock.callCount(), 0)
  time.advance(1); assert.equal(video.play.mock.callCount(), 1)
  assert.equal(video.srcObject, stream)
  video.currentTime++
  time.advance(2000); assert.equal(pcs.length, 0)
  s.resumeVideo()
  time.advance(3199); assert.equal(pcs.length, 0)
  time.advance(1); assert.equal(pcs.length, 1)
  time.advance(20000)
  assert.equal(pcs.length, 1)
  assert.deepEqual(sent.map(m => m.type), ['media-ready'])
  assert.equal(navigator.mediaDevices.getUserMedia.mock.callCount(), 0)
  s.stopMedia()
})

test('WM15: no reconnect in background, after another freeze, or after leaving', t => {
  const {s, video, time, pcs, documentEvents} = liveViewer(t)
  s.bindExpertMedia()
  s.resumeVideo()
  document.hidden = true
  time.advance(5000); assert.equal(video.play.mock.callCount(), 0)
  document.hidden = false; documentEvents.visibilitychange()
  time.advance(1200); assert.equal(video.play.mock.callCount(), 1)
  s.freezeWanted = true
  time.advance(2000); assert.equal(pcs.length, 0)
  s.freezeWanted = false
  s.resumeVideo(); s.stopMedia()
  assert.equal(time.timers.size, 0)
})

test('WM16: muted WebRTC video accepts JPEG until the track is usable again', t => {
  const {s, video, track, time, pcs} = liveViewer(t)
  s.resumeVideo()
  track.muted = true
  s.receiveFallbackFrame({image: 'new-frame'})
  assert.equal(s.rtcConnected, false)
  assert.equal(s.$('relay-frame').src, 'new-frame')
  assert.equal(video.classList.contains('hidden'), true)
  assert.equal(s.showConnectedVideo(), false)
  time.advance(5000); assert.equal(pcs.length, 0)
  track.muted = false
  assert.equal(s.showConnectedVideo(), true)
  assert.equal(video.classList.contains('hidden'), false)
  assert.equal(s.$('relay-frame').classList.contains('hidden'), true)
})

test('WV01: voice candidate cap 63/64/65, mediaId filtering and peer replacement', async t => {
  const f = fixture(t), s = f.shared
  s.participantId = 'Z'
  s.participants = ['A', 'Z'].map(id => ({id, role: 'expert', approved: true, online: true}))
  const voice = createExpertVoice(s); voice.syncVoicePeers()
  const c = s.voicePeers.get('A')
  for (let i = 0; i < 65; i++) {
    await voice.receiveVoiceSignal({from: 'A', mediaId: i % 2 ? 'old' : 'new', signal: {candidate: {id: i}}})
    if (i >= 62) assert.equal(c.pending.length, Math.min(i + 1, 64))
  }
  await voice.receiveVoiceSignal({from: 'A', mediaId: 'new', signal: {description: {type: 'offer'}}})
  assert.equal(c.pending.length, 0)
  assert.deepEqual(c.peer.pc.ice.map(candidate => candidate.id), Array.from({length: 32}, (_, i) => i * 2))
  await voice.receiveVoiceSignal({from: 'A', mediaId: 'old', signal: {candidate: {id: 999}}})
  assert.equal(c.peer.pc.ice.length, 32)
  await voice.receiveVoiceSignal({from: 'A', mediaId: 'replacement', signal: {description: {type: 'offer'}}})
  assert.notEqual(s.voicePeers.get('A'), c); assert.equal(c.peer.pc.closed, true); assert.equal(c.audio.removed, true)
  s.participants[0].approved = false; voice.syncVoicePeers()
  assert.equal(s.voicePeers.size, 0)
  await voice.receiveVoiceSignal({from: 'A', signal: {candidate: {id: 1}}})
  voice.stopVoicePeers()
})

test('WV02: initiator retries once, ignores removed-peer timer and marks microphone failure', async t => {
  const f = fixture(t), s = f.shared
  s.participantId = 'A'; s.participants = ['A', 'B', 'C'].map(id => ({id, role: 'expert', approved: true, online: true}))
  const voice = createExpertVoice(s); voice.syncVoicePeers(); await flush()
  const b = s.voicePeers.get('B'), c = s.voicePeers.get('C')
  b.peer.pc.connectionState = 'disconnected'; b.peer.pc.onconnectionstatechange(); b.peer.pc.onconnectionstatechange()
  f.time.advance(2999); assert.equal(b.peer.pc.offers.length, 1)
  f.time.advance(1); await flush(); assert.equal(b.peer.pc.offers.length, 2)
  assert.deepEqual(b.peer.pc.offers[1], {iceRestart: true})
  c.peer.pc.connectionState = 'failed'; c.peer.pc.onconnectionstatechange()
  c.sender.replaceTrack = async () => { throw new Error('replace failed') }
  await voice.updateVoiceMicrophone(); assert.equal(c.failed, true)
  voice.stopVoicePeers(); f.time.advance(3000); await flush()
  assert.equal(c.peer.pc.offers.length, 1); assert.equal(s.voicePeers.size, 0)
})

function phoneConnection(t) {
  const f = fixture(t), s = f.shared
  Object.assign(s, createPhoneMedia(s))
  s.stream = {getTracks: () => [{kind: 'video', stop() {}}], getVideoTracks: () => [{readyState: 'live'}]}
  s.approveViewer({participantId: 'A'}); s.readyViewer({from: 'A', mediaId: 'first'})
  return {...f, connection: s.connections.get('A')}
}

test('WM05: phone recovery waits three seconds, restarts ICE once, then requests one rebuild', async t => {
  const f = phoneConnection(t), s = f.shared, c = f.connection, pc = c.peer.pc
  await flush(); pc.connectionState = 'disconnected'; pc.onconnectionstatechange()
  f.time.advance(2999); await flush(); assert.equal(pc.offers.length, 1)
  f.time.advance(1); await flush(); assert.deepEqual(pc.offers, [undefined, {iceRestart: true}])
  f.time.advance(7999); assert.equal(f.sent.filter(m => m.type === 'media-retry').length, 0)
  f.time.advance(1); assert.deepEqual(f.sent.filter(m => m.type === 'media-retry'), [{type: 'media-retry', to: 'A'}])
  f.time.advance(60000); await flush(); assert.equal(pc.offers.length, 2)
  assert.equal(f.sent.filter(m => m.type === 'media-retry').length, 1)
  pc.connectionState = 'connected'; pc.onconnectionstatechange()
  assert.equal(c.failed, false); assert.equal(c.iceRestarted, false); assert.equal(c.rebuilt, false)
  assert.equal(f.time.timers.size, 0)
  pc.connectionState = 'failed'; pc.onconnectionstatechange(); f.time.advance(0); await flush()
  assert.equal(pc.offers.length, 3, 'A recovered connection gets a fresh recovery budget')
  s.stopMedia()
})

test('WM06: unstable signaling postpones recovery and removed peers cannot send retries', async t => {
  const f = phoneConnection(t), s = f.shared, pc = f.connection.peer.pc
  await flush(); pc.signalingState = 'have-local-offer'; pc.connectionState = 'failed'; pc.onconnectionstatechange()
  f.time.advance(0); await flush(); assert.equal(pc.offers.length, 1)
  f.time.advance(2000); await flush(); assert.equal(pc.offers.length, 1)
  pc.signalingState = 'stable'; f.time.advance(2000); await flush(); assert.equal(pc.offers.length, 2)
  const recovery = [...f.time.timers.values()].find(timer => timer.delay === 8000).fn
  s.resetConnection('A'); recovery(); f.time.advance(8000)
  assert.equal(f.sent.filter(m => m.type === 'media-retry').length, 0)
  assert.equal(f.time.timers.size, 0); assert.equal(pc.closed, true)
})

test('WM07: foreground and online recovery detect a silently repaired peer', async t => {
  const f = phoneConnection(t), s = f.shared, c = f.connection, pc = c.peer.pc
  s.bindPhoneMedia(); await flush()
  pc.connectionState = 'disconnected'; pc.onconnectionstatechange()
  document.hidden = true; f.documentEvents.visibilitychange()
  f.time.advance(0); await flush(); assert.equal(pc.offers.length, 1)
  document.hidden = false; f.documentEvents.visibilitychange()
  pc.connectionState = 'connected'; f.time.advance(0); await flush()
  assert.equal(pc.offers.length, 1); assert.equal(c.failed, false); assert.equal(f.time.timers.size, 0)
  pc.connectionState = 'failed'; f.windowEvents.online(); f.time.advance(0); await flush()
  assert.equal(pc.offers.length, 2)
  s.stopMedia()
})

test('WM08: audio-only grace waits two seconds then adds late video to the same peer', async t => {
  const f = fixture(t), s = f.shared; Object.assign(s, createPhoneMedia(s))
  const audio = {kind: 'audio', stop() {}}
  s.micStream = {getTracks: () => [audio]}
  s.approveViewer({participantId: 'A'}); s.readyViewer({from: 'A', mediaId: 'one'})
  f.time.advance(1999); assert.equal(f.pcs.length, 0)
  f.time.advance(1); await flush(); assert.equal(f.pcs.length, 1)
  const pc = f.pcs[0]; assert.deepEqual(pc.tracks, [audio])
  pc.connectionState = 'connected'; pc.onconnectionstatechange(); assert.deepEqual(s.relayTargets(), ['A'])
  const video = {kind: 'video', readyState: 'live', stop() {}}
  s.stream = {getTracks: () => [video], getVideoTracks: () => [video]}; s.shareStream(); await flush()
  assert.deepEqual(pc.tracks, [audio, video]); assert.equal(f.pcs.length, 1); assert.deepEqual(s.relayTargets(), [])
  video.muted = true; assert.deepEqual(s.relayTargets(), ['A'])
  video.muted = false; assert.deepEqual(s.relayTargets(), [])
  video.readyState = 'ended'; assert.deepEqual(s.relayTargets(), ['A'])
  s.stopMedia()
})

test('WM09: force-relay and absent media do not create empty WebRTC peers', t => {
  const f = fixture(t), s = f.shared; Object.assign(s, createPhoneMedia(s))
  s.approveViewer({participantId: 'A'}); s.readyViewer({from: 'A', mediaId: 'one'})
  f.time.advance(2000); assert.equal(f.pcs.length, 0)
  s.forceRelay = true; s.stream = {getTracks: () => [], getVideoTracks: () => []}; s.startPeer()
  assert.equal(f.pcs.length, 0); assert.deepEqual(s.relayTargets(), ['A'])
  f.time.advance(13000); assert.equal(s.connections.get('A').failed, true)
  s.$('retry-media-phone').onclick(); assert.deepEqual(f.sent, [{type: 'media-retry', to: 'A'}])
  s.stopMedia(); assert.equal(f.time.timers.size, 0)
})

for (const side of ['phone', 'expert']) test(`WM10/${side}: microphone retry attaches audio once and stop releases tracks`, async t => {
  const f = fixture(t), s = f.shared
  Object.assign(s, side === 'phone' ? createPhoneMedia(s) : createExpertMedia(s))
  let stops = 0, requests = 0
  const track = {kind: 'audio', enabled: true, stop: () => stops++}
  navigator.mediaDevices.getUserMedia = async () => { requests++; return {getTracks: () => [track], getAudioTracks: () => [track]} }
  if (side === 'expert') s.newPeer()
  else {
    s.stream = {getTracks: () => [], getVideoTracks: () => []}
    s.approveViewer({participantId: 'A'}); s.readyViewer({from: 'A', mediaId: 'one'})
  }
  await s.acquireMicrophone(); await s.acquireMicrophone(); await flush()
  assert.equal(requests, 1); assert.deepEqual(f.pcs[0].tracks, [track])
  assert.equal(s.$('audio-status').textContent, 'Microphone on')
  if (side === 'expert') {
    s.bindExpertMedia(); s.$('mute-expert').onclick(); assert.equal(track.enabled, false)
    s.$('mute-expert').onclick(); assert.equal(track.enabled, true)
  }
  s.stopMedia(); s.stopMedia()
  assert.equal(stops, 1); assert.equal(f.pcs[0].closed, true); assert.equal(f.time.timers.size, 0)
})

test('WM11: expert handles streamless tracks, blocked autoplay and video loss', async t => {
  const f = fixture(t), s = f.shared; Object.assign(s, createExpertMedia(s))
  s.newPeer(); s.bindExpertMedia()
  const pc = s.peer.pc, audio = s.$('remote-audio'), video = s.$('live-video')
  audio.play = async () => { throw new Error('gesture required') }
  pc.ontrack({streams: [], track: {kind: 'audio'}}); await flush()
  assert.equal(audio.srcObject.getTracks().length, 1); assert.match(s.$('audio-status').textContent, /Click the page/)
  audio.paused = true; audio.play = t.mock.fn(async () => {}); f.documentEvents.pointerdown()
  assert.equal(audio.play.mock.callCount(), 1)
  pc.connectionState = 'connected'; pc.onconnectionstatechange()
  assert.equal(s.$('video-status').textContent, 'Waiting for their video')
  Object.assign(video, {readyState: 2, videoWidth: 640})
  pc.ontrack({streams: [], track: {kind: 'video', readyState: 'live'}})
  video.events.loadeddata(); video.events.playing()
  assert.equal(s.rtcConnected, true); assert.equal(s.$('video-status').textContent, 'Live')
  pc.connectionState = 'disconnected'; pc.onconnectionstatechange()
  assert.equal(s.rtcConnected, false); assert.equal(video.classList.contains('hidden'), true)
  s.stopMedia()
})

test('WM12: ending while voice microphone replacement is pending must keep microphone controls off', async t => {
  const f = fixture(t), s = f.shared, gate = deferred()
  Object.assign(s, createExpertMedia(s)); s.updateVoiceMicrophone = () => gate.promise
  let stopped = 0
  navigator.mediaDevices.getUserMedia = async () => ({getTracks: () => [{stop: () => stopped++}]})
  const acquiring = s.acquireMicrophone(); await flush()
  assert.ok(s.micStream, 'The permission has completed; only voice-peer replacement is still pending')
  s.stopMedia(); s.terminalMessage = 'Room ended'; gate.resolve(); await acquiring
  assert.equal(stopped, 1); assert.equal(s.micStream, null); assert.equal(s.peer, null)
  assert.equal(s.$('audio-status').textContent, 'Microphone off')
  assert.equal(s.$('mute-expert').disabled, true)
})
