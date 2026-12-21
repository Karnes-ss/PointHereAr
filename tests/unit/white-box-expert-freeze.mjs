import test from 'node:test'
import assert from 'node:assert/strict'
import {createExpertFreeze} from '../../src/client/expert/freeze.js'
import {replaceGlobal, element, deferred} from '../helpers/white-box.mjs'

function fixture(t) {
  const nodes = new Map(), sent = [], messages = [], draws = []
  let seed = 98765
  const pixels = Uint8Array.from({length: 160 * 240}, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return 40 + (seed >>> 24) % 170
  })
  let sampled = pixels
  const context = {drawImage: (...args) => draws.push(args), getImageData: () => ({
    data: Uint8Array.from({length: sampled.length * 4}, (_, i) => i % 4 === 3 ? 255 : sampled[Math.floor(i / 4)]),
  })}
  replaceGlobal(t, 'document', {createElement: () => ({getContext: () => context, toDataURL: () => 'data:image/jpeg;base64,preview'})})
  replaceGlobal(t, 'requestAnimationFrame', fn => fn())
  const s = {$: id => { if (!nodes.has(id)) nodes.set(id, {...element(), naturalWidth: 160, naturalHeight: 240, decode: async () => {}}); return nodes.get(id) },
    send: msg => sent.push(msg), status: msg => messages.push(msg), releaseAnnotation: t.mock.fn(), resetZoom: t.mock.fn(),
    updateLockControls: t.mock.fn(), syncOverlay: t.mock.fn(), drawOverlay: t.mock.fn(), submitGesture: t.mock.fn(), tool: 'arrow'}
  Object.assign(s, createExpertFreeze(s))
  const receive = async (gesture, extra = {}) => {
    s.requestFrozenFrame(); s.previewFrame = {width: 160, height: 240, pixels}; s.queuedGesture = gesture
    await s.receiveFrozenFrame({id: s.requestedFreezeId, image: 'data:image/jpeg;base64,final', ...extra})
  }
  return {s, sent, messages, draws, context, pixels, receive, sample: value => { sampled = value }}
}

test('WE01: live transition clears gestures and releases annotation only when requested', t => {
  const {s} = fixture(t)
  for (const rtcConnected of [false, true]) {
    Object.assign(s, {rtcConnected, frozen: true, frozenId: 'F', queuedGesture: {}, gesture: {}, previewFrame: {}, frozenArrows: [{}]})
    s.showLive(false)
    assert.equal(s.frozen, false); assert.equal(s.frozenId, null); assert.equal(s.queuedGesture, null)
    assert.equal(s.previewFrame, null); assert.deepEqual(s.frozenArrows, [])
    assert.equal(s.$('live-video').classList.contains('hidden'), !rtcConnected)
    assert.equal(s.$('relay-frame').classList.contains('hidden'), rtcConnected)
  }
  assert.equal(s.releaseAnnotation.mock.callCount(), 0)
  s.showLive(); assert.equal(s.releaseAnnotation.mock.callCount(), 1)
})

test('WE02: previews choose visible relay or video, scale large frames and reject unavailable canvas', t => {
  const {s, draws, context} = fixture(t), video = s.$('live-video'), relay = s.$('relay-frame')
  Object.assign(video, {videoWidth: 1920, videoHeight: 1080})
  assert.equal(s.showInstantPreview(), true); assert.equal(draws[0][0], relay)
  relay.classList.add('hidden'); draws.length = 0
  assert.equal(s.showInstantPreview(), true)
  assert.deepEqual(draws[0], [video, 0, 0, 960, 540])
  assert.equal(s.$('freeze-stage').classList.contains('hidden'), false)
  assert.equal(s.$('freeze-sync').classList.contains('hidden'), false)
  s.showLive(); video.videoWidth = 0; relay.naturalWidth = 0
  assert.equal(s.showInstantPreview(), false); assert.equal(s.frozen, false)
  relay.naturalWidth = 160; context.drawImage = () => { throw new Error('tainted') }
  assert.equal(s.showInstantPreview(), false); assert.equal(s.frozen, false)
})

test('WE03: unsolicited, stale and duplicate frozen frames cannot overwrite current image', async t => {
  const {s} = fixture(t)
  await s.receiveFrozenFrame({id: 'old', image: 'old'}); assert.equal(s.$('freeze-image').src, undefined)
  s.requestFrozenFrame(); const id = s.requestedFreezeId
  await s.receiveFrozenFrame({id: 'old', image: 'old'}); assert.equal(s.requestedFreezeId, id)
  await s.receiveFrozenFrame({id, image: 'current', arrows: 'malformed', trackingReady: false})
  assert.equal(s.frozenId, id); assert.deepEqual(s.frozenArrows, [])
  await s.receiveFrozenFrame({id, image: 'duplicate'}); assert.equal(s.$('freeze-image').src, 'current')
})

for (const gesture of [{type: 'arrow', x: 0.5, y: 0.5}, {type: 'stroke', points: [[0.4, 0.4], [0.6, 0.6]]}]) {
  test(`WE04/${gesture.type}: matching preview submits queued gesture against final frame id`, async t => {
    const f = fixture(t), input = structuredClone(gesture)
    await f.receive(input)
    assert.equal(f.s.submitGesture.mock.callCount(), 1)
    assert.deepEqual(f.s.submitGesture.mock.calls[0].arguments, [gesture, f.s.frozenId])
    assert.equal(f.s.previewFrame, null)
  })
}

for (const change of ['live', 'replacement', 'cancel']) test(`WE05/${change}: image decode finishing after state change cannot submit old gesture`, async t => {
  const f = fixture(t), s = f.s, gate = deferred()
  s.$('freeze-image').decode = () => gate.promise
  const receiving = f.receive({type: 'arrow', x: 0.5, y: 0.5})
  if (change === 'live') s.showLive()
  if (change === 'cancel') s.queuedGesture = null
  if (change === 'replacement') {
    s.requestFrozenFrame(); s.queuedGesture = null
    await s.receiveFrozenFrame({id: s.requestedFreezeId, image: 'new'})
    s.queuedGesture = {type: 'arrow', x: 0.2, y: 0.2}
  }
  gate.resolve(); await receiving
  assert.equal(s.submitGesture.mock.callCount(), 0)
})

test('WE06: unmatched preview clears queued annotation and asks for a fresh tap', async t => {
  const f = fixture(t); f.sample(new Uint8Array(160 * 240))
  await f.receive({type: 'arrow', x: 0.5, y: 0.5})
  assert.equal(f.s.queuedGesture, null); assert.equal(f.s.submitGesture.mock.callCount(), 0)
  assert.match(f.messages.at(-1), /couldn’t be matched/); assert.equal(f.s.drawOverlay.mock.callCount(), 1)
})

test('WE07: alignment moving a stroke endpoint out of frame rejects the entire gesture', async t => {
  const f = fixture(t), shifted = new Uint8Array(f.pixels.length)
  for (let y = 0; y < 240; y++) for (let x = 7; x < 160; x++) shifted[y * 160 + x] = f.pixels[y * 160 + x - 7]
  f.sample(shifted)
  await f.receive({type: 'stroke', points: [[0.01, 0.5], [0.99, 0.5]]})
  assert.equal(f.s.queuedGesture, null); assert.equal(f.s.submitGesture.mock.callCount(), 0)
  assert.match(f.messages.at(-1), /out of view/)
})
