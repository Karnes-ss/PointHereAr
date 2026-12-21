import test from 'node:test'
import assert from 'node:assert/strict'
import {clock, replaceGlobal} from '../helpers/white-box.mjs'

const context = {fillRect() {}, getImageData() { throw new Error('No sampling fixture installed') }}
const canvas = {getContext: () => context}
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
globalThis.document = {createElement: () => canvas}
const glass = await import('../../src/client/shared/glass-tone.js')
if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
else delete globalThis.document

async function fixture(t) {
  const time = clock(t)
  replaceGlobal(t, 'innerWidth', 960); replaceGlobal(t, 'innerHeight', 480)
  let color = [255, 255, 255], unreadable = false
  t.mock.method(context, 'getImageData', (x, y, width, height) => {
    if (unreadable) throw new Error('SecurityError')
    return {data: Uint8ClampedArray.from({length: width * height * 4}, (_, i) => i % 4 === 3 ? 255 : color[i % 4])}
  })
  const panel = (rect = {left: 0, top: 0, right: 960, bottom: 480, width: 960, height: 480}, thick = false) => ({
    dataset: {}, getBoundingClientRect: () => rect, classList: {contains: name => name === 'thick' && thick},
  })
  return {...glass, time, canvas, panel, color: value => { color = value }, unreadable: () => { unreadable = true }}
}

test('WG01: cover crops and contain letterboxes portrait/landscape sources without stretching', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.coverRect(200, 100, 100, 100), {x: -50, y: 0, w: 200, h: 100})
  assert.deepEqual(f.containRect(200, 100, 100, 100), {x: 0, y: 25, w: 100, h: 50})
  assert.deepEqual(f.coverRect(100, 200, 100, 100), {x: 0, y: -50, w: 100, h: 200})
  assert.deepEqual(f.containRect(100, 200, 100, 100), {x: 25, y: 0, w: 50, h: 100})
  assert.deepEqual(f.coverRect(100, 100, 100, 100), {x: 0, y: 0, w: 100, h: 100})
})

test('WG02: dark/bright backgrounds and thicker tint choose readable panel tone', async t => {
  const f = await fixture(t), normal = f.panel(), thick = f.panel(undefined, true)
  const paint = t.mock.fn()
  f.watchGlassTone(paint, () => [normal, thick])
  f.time.advance(499); assert.equal(paint.mock.callCount(), 0)
  f.time.advance(1); assert.equal(normal.dataset.tone, 'light'); assert.equal(thick.dataset.tone, 'light')
  f.color([0, 0, 0]); f.time.advance(500)
  assert.equal(normal.dataset.tone, 'dark'); assert.equal(thick.dataset.tone, 'dark')
  f.color([70, 70, 70]); f.time.advance(500)
  assert.equal(normal.dataset.tone, 'dark'); assert.equal(thick.dataset.tone, 'light')
  assert.equal(f.canvas.width, 96); assert.equal(f.canvas.height, 48)
})

test('WG03: hidden/offscreen panels keep their tone; partial panels sample visible pixels', async t => {
  const f = await fixture(t)
  const hidden = f.panel({width: 0, height: 10})
  const outside = f.panel({left: 1000, top: 0, right: 1100, bottom: 100, width: 100, height: 100})
  const partial = f.panel({left: -100, top: -100, right: 100, bottom: 100, width: 200, height: 200})
  f.watchGlassTone(() => {}, () => [hidden, outside, partial]); f.time.advance(500)
  assert.equal(hidden.dataset.tone, undefined); assert.equal(outside.dataset.tone, undefined)
  assert.equal(partial.dataset.tone, 'light')
  globalThis.innerHeight = 1; globalThis.innerWidth = 2000; f.time.advance(500)
  assert.equal(f.canvas.height, 1)
})

for (const failure of ['skip', 'paint', 'pixels']) test(`WG04/${failure}: unavailable sampling preserves the last readable tone`, async t => {
  const f = await fixture(t), panel = f.panel(); panel.dataset.tone = 'light'
  f.color([0, 0, 0])
  if (failure === 'pixels') f.unreadable()
  f.watchGlassTone(() => {
    if (failure === 'skip') return false
    if (failure === 'paint') throw new Error('not ready')
  }, () => [panel])
  assert.doesNotThrow(() => f.time.advance(500)); assert.equal(panel.dataset.tone, 'light')
})
