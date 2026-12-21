import assert from 'node:assert/strict'
import {indexWorldPoints, createFeatureAnchor, estimateAnchorOffset} from '../../src/client/ar/feature-anchor.js'

const initial = indexWorldPoints([
  {id: 1, position: {x: -0.1, y: 0, z: -1}},
  {id: 2, position: {x: 0.1, y: 0, z: -1}},
  {id: 3, position: {x: 0, y: 0.1, z: -1}},
  {id: 4, position: {x: 0, y: -0.1, z: -1}},
])
const anchor = createFeatureAnchor({x: 0, y: 0, z: -1}, initial)
assert.ok(anchor, 'Nearby map points should form a local feature anchor')

const corrected = indexWorldPoints([
  {id: 1, position: {x: 0, y: 0, z: -1}},
  {id: 2, position: {x: 0.2, y: 0, z: -1}},
  {id: 3, position: {x: 0.1, y: 0.1, z: -1}},
  {id: 4, position: {x: 0.8, y: -0.1, z: -1}},
])
const offset = estimateAnchorOffset(anchor, corrected)
assert.ok(offset, 'Three agreeing points should survive one outlier')
assert.ok(Math.abs(offset.x - 0.1) < 1e-9)
assert.equal(offset.matches, 3)

assert.equal(estimateAnchorOffset(anchor, indexWorldPoints([
  {id: 1, position: {x: 0, y: 0, z: -1}},
  {id: 2, position: {x: 0.2, y: 0, z: -1}},
])), null, 'Two visible points are insufficient for a reliable correction')

assert.equal(createFeatureAnchor({x: 10, y: 0, z: 0}, initial), null, 'Distant map points must not anchor a small target')
console.log('PASS: Local feature compensation, outlier removal and fallback with too few points')
