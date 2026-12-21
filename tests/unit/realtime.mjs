import assert from 'node:assert/strict'
import {connectRoom} from '../../src/client/shared/room.js'

// A blocked uplink must drop previews while preserving control messages.
globalThis.location = {protocol: 'http:', host: 'localhost'}
globalThis.window = {addEventListener() {}, removeEventListener() {}}
let socket
globalThis.WebSocket = class {
  static OPEN = 1
  readyState = 1
  bufferedAmount = 0
  sent = []
  constructor() { socket = this }
  send(data) { this.sent.push(JSON.parse(data)) }
  close() {}
}
const room = connectRoom('phone', null, () => {}, () => {})
socket.bufferedAmount = 1024
assert.equal(room.canSendPreview(), false)
room.send({type: 'fallback-frame', image: 'old'})
room.send({type: 'frozen-frame', image: 'required'})
room.send({type: 'annotation-result', ok: true})
assert.deepEqual(socket.sent.map(msg => msg.type), ['frozen-frame', 'annotation-result'])
socket.bufferedAmount = 0
assert.equal(room.canSendPreview(), true)
room.send({type: 'fallback-frame', image: 'fresh'})
assert.equal(socket.sent.at(-1).image, 'fresh')
room.close()
assert.equal(room.canSendPreview(), false)

// Measure capture cadence against a controlled clock, without camera/network jitter.
let now = 0, draws = 0, fps = null, shares = 0
Object.defineProperty(globalThis, 'performance', {value: {now: () => now}, configurable: true})
globalThis.Image = class {}
globalThis.document = {createElement: () => ({
  width: 0, height: 0,
  getContext: () => ({drawImage() { draws++ }}),
  captureStream(rate) { fps = rate; return {} },
})}
const shared = {approved: true, $: () => ({width: 800, height: 1200}), shareStream() { shares++ }}
const {createPhoneCamera} = await import('../../src/client/phone/camera.js')
const camera = createPhoneCamera(shared)
for (now = 0; now <= 1000; now++) camera.updateSharedFrame()
assert.ok(draws >= 14 && draws <= 15, 'Capture should stay near fifteen frames per second')
assert.equal(fps, 15)
assert.equal(shares, 1, 'Reuse the same stream across frames')
assert.equal(shared.sharedCanvas.width, 640)
assert.equal(shared.sharedCanvas.height, 960)
shared.pendingFreeze = {}
const beforeFreeze = draws
now = 1010
camera.updateSharedFrame()
assert.equal(draws, beforeFreeze + 1, 'Freeze requests should bypass normal throttling')
console.log('PASS: Congestion drops previews and preserves controls. Fresh previews resume after congestion. Capture runs at 15 fps with immediate freeze updates')
