import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {alignFrames} from '../../src/client/ar/frame-alignment.js'
import {createPhoneSpatial} from '../../src/client/phone/spatial.js'
import {replaceGlobal} from '../helpers/white-box.mjs'

function texture() {
  let seed = 98765
  return {width: 160, height: 240, pixels: Uint8Array.from({length: 160 * 240}, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return 40 + (seed >>> 24) % 170
  })}
}

test('WX01: one strong corner patch accepted; one noisy patch rejected', () => {
  const before = texture(), target = {x: 0.08, y: 0.1}
  assert.deepEqual(alignFrames(before, before, target), {dx: 0, dy: 0, matches: 1})
  const after = {...before, pixels: Uint8Array.from(before.pixels, (value, i) => value + (i % 2 ? 24 : -24))}
  assert.equal(alignFrames(before, after, target), null)
})

test('WX02: repeated texture has ambiguous minima and must not align', () => {
  const frame = {width: 160, height: 240, pixels: Uint8Array.from({length: 160 * 240}, (_, i) => i % 4 < 2 ? 40 : 200)}
  assert.equal(alignFrames(frame, frame, {x: 0.5, y: 0.5}), null)
})

test('WX03: five individually matching patches with incompatible motion are rejected', () => {
  const source = texture(), before = {...source, pixels: new Uint8Array(source.pixels.length)}, after = {...source, pixels: new Uint8Array(source.pixels.length)}
  for (const [cx, cy, dx, dy] of [[80, 120, 0, 0], [61, 120, -8, 0], [99, 120, 8, 0], [80, 91, 0, -8], [80, 149, 0, 8]]) {
    for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) {
      const value = source.pixels[(cy + y) * 160 + cx + x]
      before.pixels[(cy + y) * 160 + cx + x] = value
      after.pixels[(cy + y + dy) * 160 + cx + x + dx] = value
    }
  }
  assert.equal(alignFrames(before, after, {x: 0.5, y: 0.5}), null)
})

test('WX04: successful alignment shifts points and rejects shifted points outside frame', t => {
  const before = texture(), pixels = new Uint8Array(before.pixels.length)
  for (let y = 0; y < 240; y++) for (let x = 7; x < 160; x++) pixels[y * 160 + x] = before.pixels[y * 160 + x - 7]
  replaceGlobal(t, 'document', {createElement: () => ({getContext: () => ({drawImage() {},
    getImageData: () => ({data: Uint8Array.from({length: pixels.length * 4}, (_, i) => i % 4 === 3 ? 255 : pixels[Math.floor(i / 4)])}),
  })})})
  const failures = [], camera = new THREE.PerspectiveCamera()
  const shared = {canvas: {width: 160, height: 240}, frozen: {frame: before},
    validPoint: (x, y) => x >= 0 && x <= 1 && y >= 0 && y <= 1, failAnnotation: (...args) => failures.push(args)}
  const spatial = createPhoneSpatial(shared, {getMode: () => 'ar', getCamera: () => camera})
  assert.deepEqual(spatial.alignedFrozenPoints([[0.5, 0.5]], {}), [[0.5 + 7 / 160, 0.5]])
  assert.equal(spatial.alignedFrozenPoints([[0.01, 0.5], [0.99, 0.5]], {}), null)
  assert.match(failures.at(-1)[1], /out of view/)
})
