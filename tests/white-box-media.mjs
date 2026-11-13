import test from 'node:test'
import assert from 'node:assert/strict'
import {createPhoneMedia} from '../src/phone/media.js'
import {createExpertMedia} from '../src/expert/media.js'
import {createExpertVoice} from '../src/expert/voice.js'
import {clock, replaceGlobal, element, deferred} from './helpers/white-box.mjs'

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
function fixture(t) {
  const time = clock(t), nodes = new Map(), sent = [], pcs = []
  const node = () => ({...element(), dataset: {}, isConnected: true, setAttribute() {}, addEventListener() {},
    play: async () => {}, pause() {}, remove() { this.removed = true }})
  replaceGlobal(t, 'document', {createElement: node, body: {append() {}}, querySelector: () => ({append() {}}), addEventListener() {}})
  replaceGlobal(t, 'window', {addEventListener() {}})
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
  return {shared, time, nodes, sent, pcs}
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
