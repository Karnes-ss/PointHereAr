import assert from 'node:assert/strict'
import {alignFrames, shiftPoint} from '../../src/client/ar/frame-alignment.js'

const width = 160, height = 240
let seed = 12345
const pixels = new Uint8Array(width * height)
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0
  pixels[y * width + x] = 40 + ((seed >>> 24) % 170)
}
const before = {width, height, pixels}
const shifted = new Uint8Array(width * height)
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const fromX = x - 7, fromY = y + 5
  shifted[y * width + x] = fromX >= 0 && fromY < height ? Math.min(255, pixels[fromY * width + fromX] + 4) : 0
}
const alignment = alignFrames(before, {width, height, pixels: shifted}, {x: 0.5, y: 0.5})
assert.ok(alignment, 'Small camera motion should be matched on a textured image')
assert.equal(alignment.dx * width, 7)
assert.equal(alignment.dy * height, -5)
assert.ok(alignment.matches >= 2)
assert.deepEqual(shiftPoint([0.5, 0.5], alignment), [0.5 + 7 / width, 0.5 - 5 / height])

const plain = {width, height, pixels: new Uint8Array(width * height).fill(100)}
assert.equal(alignFrames(plain, plain, {x: 0.5, y: 0.5}), null, 'Uniform surfaces must not invent a registration')
assert.equal(alignFrames(before, {width: width - 1, height, pixels: shifted}, {x: 0.5, y: 0.5}), null, 'Orientation or size changes must be rejected')
console.log('PASS: Frozen frames align small shifts and reject low texture or invalid dimensions')
