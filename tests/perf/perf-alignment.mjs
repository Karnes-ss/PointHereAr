// node tests/perf/perf-alignment.mjs [--compare]   (comparison needs git history)
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {alignFrames} from '../../src/client/ar/frame-alignment.js'
import {createFeatureAnchor, estimateAnchorOffset, indexWorldPoints} from '../../src/client/ar/feature-anchor.js'

const baseline = '1f66d2ec0bdea0ca5dd17f5e097c9540552cb958'
let original
if (process.argv.includes('--compare')) {
  const source = execFileSync('git', ['show', `${baseline}:src/frame-alignment.js`])
  original = (await import(`data:text/javascript;base64,${source.toString('base64')}`)).alignFrames
}

let seed = 20261212
function randomByte() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed >>> 24
}

function pair(width, height, dx, dy, noise = 0, texture = 'random') {
  const pixels = Uint8Array.from({length: width * height}, (_, i) => {
    if (texture === 'repeat') return (i % 4) * 60
    if (texture === 'smooth') {
      const x = i % width, y = Math.floor(i / width)
      return 128 + 58 * Math.sin(x / 6 + y / 13) + 39 * Math.cos(y / 5) + 24 * Math.sin(x * y / 1200)
    }
    return 40 + randomByte() % 170
  })
  const shifted = new Uint8Array(pixels.length)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = x - dx, sy = y - dy
    if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue
    const value = pixels[sy * width + sx] + 4 + Math.round(noise * (randomByte() / 127.5 - 1))
    shifted[y * width + x] = Math.max(0, Math.min(255, value))
  }
  return [{width, height, pixels}, {width, height, pixels: shifted}, {x: 0.5, y: 0.5}]
}

const cases = [
  ['still', pair(144, 256, 0, 0), {dx: 0, dy: 0, matches: 5}],
  ['motion', pair(144, 256, 7, -5, 8), {dx: 7 / 144, dy: -5 / 256, matches: 5}],
  ['boundary', pair(256, 256, -24, 24, 8), {dx: -24 / 256, dy: 24 / 256, matches: 5}],
  ['out of range', pair(144, 256, 30, 0), null],
  ['ambiguous', pair(144, 256, 0, 0, 0, 'repeat'), null],
  ['smooth motion', pair(144, 256, -6, 7, 4, 'smooth'), {dx: -6 / 144, dy: 7 / 256, matches: 2}],
]
for (const [name, input, expected] of cases) {
  assert.deepEqual(alignFrames(...input), expected, name)
  if (original) assert.deepEqual(original(...input), expected, name)
}

if (original) {
  for (let i = 0; i < 120; i++) {
    const input = pair(80 + randomByte() % 177, 128 + randomByte() % 129,
      randomByte() % 41 - 20, randomByte() % 41 - 20, randomByte() % 96,
      i % 10 === 0 ? 'repeat' : i % 3 === 0 ? 'smooth' : 'random')
    input[2] = {x: randomByte() / 255, y: randomByte() / 255}
    assert.deepEqual(alignFrames(...input), original(...input), `seeded case ${i}`)
  }
  console.log(120 + cases.length, 'results match', baseline)

  // Quantized coordinates produce equal-distance ties at the 12-point cutoff.
  const source = execFileSync('git', ['show', baseline + ':src/feature-anchor.js'])
  const old = await import('data:text/javascript;base64,' + source.toString('base64'))
  const scratch = {xs: [], ys: [], zs: [], sorted: []}
  const origin = {x: 0, y: 0, z: 0}
  seed = 12122026
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  for (let i = 0; i < 2500; i++) {
    const points = Array.from({length: i % 81}, (_, id) => ({id, position: {
      x: Math.floor(random() * 12) / 10, y: Math.floor(random() * 6) / 10, z: Math.floor(random() * 8) / 10,
    }}))
    const map = indexWorldPoints(points)
    const anchor = old.createFeatureAnchor(origin, map)
    assert.deepEqual(createFeatureAnchor(origin, map), anchor)
    for (const {id, position} of points) {
      if (random() < 0.2) map.delete(String(id))
      position.x += random() * (i % 4 === 0 ? 0.02 : 0.45)
      position.z += random() * 0.1
    }
    assert.deepEqual(estimateAnchorOffset(anchor, map, scratch), old.estimateAnchorOffset(anchor, map))
  }
  console.log('2500 anchor and offset results match', baseline)
}

function timings(fn, input) {
  for (let i = 0; i < 10; i++) fn(...input)
  const ms = Array.from({length: 51}, () => {
    const start = performance.now()
    fn(...input)
    return performance.now() - start
  }).sort((a, b) => a - b)
  return [ms[25], ms[48]]
}

console.log('Node', process.version, 'milliseconds per alignFrames, 10 warm-up + 51 timed calls')
console.table(cases.map(([name, input]) => {
  const [p50, p95] = timings(alignFrames, input)
  const result = {name, p50: p50.toFixed(3), p95: p95.toFixed(3)}
  if (!original) return result
  const [old50, old95] = timings(original, input)
  return {...result, old50: old50.toFixed(3), old95: old95.toFixed(3), speedup: (old50 / p50).toFixed(2)}
}))
