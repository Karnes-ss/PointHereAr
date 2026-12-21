import assert from 'node:assert/strict'
import * as THREE from 'three'
import {projectStrokeOnPlane} from '../../src/client/ar/spatial-stroke.js'

const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100)
camera.position.set(0, 0, 0)
camera.lookAt(0, 0, -1)
const screenPoints = [[0.2, 0.3], [0.35, 0.36], [0.5, 0.5], [0.65, 0.57], [0.8, 0.7]]
const inconsistentHits = [
  {x: -0.2, y: 0.1, z: -0.7},
  {x: -0.1, y: 0.1, z: -1.4},
  {x: 0, y: 0, z: -1},
  {x: 0.1, y: -0.1, z: -1.5},
  {x: 0.2, y: -0.2, z: -0.8},
]
const result = projectStrokeOnPlane(screenPoints, inconsistentHits, camera)
assert.ok(result)
assert.equal(result.hitCount, 5)
assert.equal(result.points.length, screenPoints.length)
for (let i = 0; i < result.points.length; i++) {
  assert.ok(Math.abs(result.points[i].z + 1) < 1e-6, 'Depth jitter must not bend the stroke')
  const projected = result.points[i].clone().project(camera)
  assert.ok(Math.abs((projected.x + 1) / 2 - screenPoints[i][0]) < 1e-6)
  assert.ok(Math.abs((1 - projected.y) / 2 - screenPoints[i][1]) < 1e-6)
}
assert.equal(projectStrokeOnPlane(screenPoints, [inconsistentHits[0]], camera), null)
console.log('PASS: Strokes preserve their shape at a common depth and reject insufficient anchor points')
