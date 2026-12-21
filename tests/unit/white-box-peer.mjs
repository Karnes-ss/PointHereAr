import test from 'node:test'
import assert from 'node:assert/strict'
import {createPeer, connectRoom} from '../../src/client/shared/room.js'

function fixture(t, hooks = {}, beforeAnswer) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection')
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'RTCPeerConnection', descriptor); else delete globalThis.RTCPeerConnection })
  const calls = [], sent = [], tracks = [], states = []
  globalThis.RTCPeerConnection = class {
    constructor(config) { this.config = config; Object.assign(this, hooks) }
    async createOffer(options) { calls.push(['offer', options]); return {type: 'offer'} }
    async setLocalDescription(value) { calls.push(['local', value]); this.localDescription = value }
    async setRemoteDescription(value) { calls.push(['remote', value]); this.remoteDescription = value }
    async createAnswer() { calls.push(['answer']); return {type: 'answer'} }
    async addIceCandidate(value) { calls.push(['ice', value]) }
    addTrack(track, stream) { calls.push(['track', track, stream]) }
    close() { calls.push(['close']) }
  }
  const peer = createPeer(value => sent.push(value), (...args) => tracks.push(args), value => states.push(value), [], beforeAnswer || (async () => calls.push(['beforeAnswer'])))
  t.after(() => peer.close())
  return {peer, calls, sent, tracks, states}
}

for (const count of [0, 1, 3]) test(`WP01/${count}: queued ICE drains once in order before answering`, async t => {
  const {peer, calls, sent, tracks, states} = fixture(t)
  for (let i = 0; i < count; i++) await peer.receive({candidate: {id: i}})
  assert.deepEqual(calls, [])
  await peer.receive({description: {type: 'offer'}})
  assert.deepEqual(calls.map(c => c[0]), ['remote', ...Array(count).fill('ice'), 'beforeAnswer', 'answer', 'local'])
  assert.deepEqual(calls.filter(c => c[0] === 'ice').map(c => c[1].id), Array.from({length: count}, (_, i) => i))
  assert.deepEqual(sent, [{description: {type: 'answer'}}])
  await peer.receive({description: {type: 'answer'}})
  assert.equal(calls.filter(c => c[0] === 'ice').length, count)
  await peer.receive({candidate: {id: 'late'}})
  assert.deepEqual(calls.at(-1), ['ice', {id: 'late'}])
  peer.pc.onicecandidate({candidate: null})
  assert.equal(sent.length, 1)
  peer.pc.onicecandidate({candidate: {id: 'local'}})
  assert.deepEqual(sent.at(-1), {candidate: {id: 'local'}})
  peer.pc.ontrack({streams: ['stream'], track: 'audio'})
  peer.pc.connectionState = 'connected'; peer.pc.onconnectionstatechange()
  assert.deepEqual(tracks, [['stream', 'audio']]); assert.deepEqual(states, ['connected'])
})

for (const stage of ['beforeAnswer', 'answerLocalDescription']) test(`WP06/${stage}: close during answer preparation`, async t => {
  let enter, finish
  const entered = new Promise(resolve => { enter = resolve })
  const gate = new Promise(resolve => { finish = resolve })
  const pause = async () => { enter(); await gate }
  const {peer, calls, sent} = fixture(t, stage === 'answerLocalDescription' ? {setLocalDescription: pause} : {}, stage === 'beforeAnswer' ? pause : undefined)
  const operation = peer.receive({description: {type: 'offer'}})
  await entered; peer.close()
  const count = calls.length
  finish(); await operation
  assert.equal(calls.length, count)
  assert.deepEqual(sent, [])
})

test('WP07: concurrent candidate waits for pending remote description', async t => {
  let finish
  const gate = new Promise(resolve => { finish = resolve })
  const {peer, calls} = fixture(t, {async setRemoteDescription(description) { await gate; this.remoteDescription = description }})
  const offer = peer.receive({description: {type: 'offer'}})
  await peer.receive({candidate: {id: 'during-description'}})
  assert.deepEqual(calls, [])
  finish(); await offer
  assert.deepEqual(calls[0], ['ice', {id: 'during-description'}])
})

test('WP08: candidate-drain error rejects, remaining batch is discarded (current behavior)', async t => {
  const seen = []
  const {peer} = fixture(t, {async addIceCandidate(candidate) { seen.push(candidate.id); if (candidate.id === 2) throw new Error('bad candidate') }})
  for (const id of [1, 2, 3]) await peer.receive({candidate: {id}})
  await assert.rejects(peer.receive({description: {type: 'offer'}}), /bad candidate/)
  assert.deepEqual(seen, [1, 2])
  await peer.receive({description: {type: 'offer'}})
  assert.deepEqual(seen, [1, 2], 'The caller must rebuild or resend; no hidden retry queue remains')
})

test('WP02: offer options, stream tracks and operations after close', async t => {
  const {peer, calls, sent} = fixture(t)
  const stream = {getTracks: () => ['audio', 'video']}
  peer.addStream({getTracks: () => []}); peer.addStream(stream)
  assert.deepEqual(calls, [['track', 'audio', stream], ['track', 'video', stream]])
  await peer.offer({iceRestart: true})
  assert.deepEqual(calls[2], ['offer', {iceRestart: true}])
  assert.deepEqual(sent, [{description: {type: 'offer'}}])
  peer.close()
  const length = calls.length
  await peer.offer(); await peer.receive({candidate: {id: 1}}); peer.addStream(stream)
  assert.equal(calls.length, length)
  for (const key of ['onicecandidate', 'ontrack', 'onconnectionstatechange']) assert.equal(peer.pc[key], null)
})

// Close at each await boundary; no later operation or signal may escape.
for (const stage of ['createOffer', 'setLocalDescription', 'setRemoteDescription', 'addIceCandidate', 'createAnswer']) {
  test(`WP03/${stage}: closing during awaited operation stops continuation`, async t => {
    let entered, finish
    const started = new Promise(resolve => { entered = resolve })
    const gate = new Promise(resolve => { finish = resolve })
    const {peer, sent, calls} = fixture(t, {[stage]: async () => { entered(); await gate; return {type: 'offer'} }})
    if (stage === 'addIceCandidate') {
      await peer.receive({candidate: {id: 1}}); await peer.receive({candidate: {id: 2}})
    }
    const operation = ['createOffer', 'setLocalDescription'].includes(stage) ? peer.offer() : peer.receive({description: {type: 'offer'}})
    await started
    peer.close()
    const length = calls.length
    finish()
    await operation
    assert.equal(calls.length, length)
    assert.deepEqual(sent, [])
  })
}

for (const method of ['createOffer', 'setRemoteDescription', 'addIceCandidate']) {
  test(`WP04/${method}: failures propagate while open and are suppressed after close`, async t => {
    const failure = new Error('injected failure')
    const {peer} = fixture(t, {[method]: async () => { throw failure }})
    if (method === 'addIceCandidate') peer.pc.remoteDescription = {type: 'answer'}
    const run = () => method === 'createOffer' ? peer.offer() : peer.receive(method === 'addIceCandidate' ? {candidate: {id: 1}} : {description: {type: 'offer'}})
    await assert.rejects(run(), error => error === failure)
    peer.pc[method] = async () => { peer.close(); throw failure }
    await assert.doesNotReject(run())
  })
}

test('WP05: client should ignore invalid room message shapes', t => {
  let room
  t.after(() => room?.close())
  for (const [name, value] of Object.entries({location: {protocol: 'https:', host: 'example.org'}, window: {addEventListener() {}, removeEventListener() {}}})) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name] })
    globalThis[name] = value
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'WebSocket', descriptor); else delete globalThis.WebSocket })
  let socket
  globalThis.WebSocket = class { constructor() { socket = this } close() {} }
  const received = []
  room = connectRoom('phone', null, message => received.push(message), () => {})
  assert.doesNotThrow(() => socket.onmessage({data: 'not json'}))
  for (const data of ['null', '[]', '0', '"status"', '{}', '{"type":null}']) assert.doesNotThrow(() => socket.onmessage({data}))
  assert.deepEqual(received, [])
})
