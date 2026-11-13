import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {createPhoneSpatial} from '../src/phone/spatial.js'
import {createPhoneFreeze} from '../src/phone/freeze.js'

function replace(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name] })
}

test('WA01: tracking grace, stale features, jump limit and marker loop combinations', t => {
  let now = 100, mode = 'simulate', tracking = 'NORMAL'
  replace(t, 'performance', {now: () => now})
  const pills = []
  const shared = {markers: [], worldPoints: new Map(), lastWorldPointsAt: 100, pill: (...args) => pills.push(args)}
  const spatial = createPhoneSpatial(shared, {getMode: () => mode, getTracking: () => tracking})
  spatial.updateSpatialMarkers()
  assert.deepEqual(pills, [])
  mode = 'ar'
  spatial.updateSpatialMarkers()
  assert.deepEqual(pills.at(-1), ['Tracking', true])
  const unanchored = {object: new THREE.Object3D()}
  const anchored = {object: new THREE.Object3D(), basePosition: new THREE.Vector3(), anchorLastSeen: now,
    anchor: {references: [0, 1, 2].map(id => ({id: String(id), x: 0, y: 0, z: 0}))}}
  shared.markers = [unanchored, anchored]
  shared.worldPoints = new Map([0, 1, 2].map(id => [String(id), {x: 0.1, y: 0, z: 0}]))
  spatial.updateSpatialMarkers()
  assert.ok(Math.abs(anchored.object.position.x - 0.02) < 1e-9)
  assert.deepEqual(pills.at(-1), ['Tracking · Some annotations may drift', false])
  shared.markers = [anchored]
  anchored.object.position.x = 0.3
  spatial.updateSpatialMarkers()
  assert.equal(anchored.object.position.x, 0.3, 'Large correction must not move the marker')
  assert.deepEqual(pills.at(-1), ['Tracking · Check annotations', false])
  tracking = 'LIMITED'
  now = 1599
  spatial.updateSpatialMarkers()
  assert.equal(anchored.object.visible, true)
  now = 1600
  spatial.updateSpatialMarkers()
  assert.equal(anchored.object.visible, false, 'Hide exactly at the 1500ms grace limit')
  tracking = 'NORMAL'
  shared.lastWorldPointsAt = now - 750
  anchored.anchorLastSeen = now - 1200
  spatial.updateSpatialMarkers()
  assert.equal(anchored.object.visible, true)
  assert.deepEqual(pills.at(-1), ['Tracking · Adjusting annotations', true])
  now++
  spatial.updateSpatialMarkers()
  assert.deepEqual(pills.at(-1), ['Tracking · Check annotations', false])
  shared.lastWorldPointsAt = now - 749
  assert.ok(spatial.anchorNear(new THREE.Vector3()))
  now++
  assert.equal(spatial.anchorNear(new THREE.Vector3()), null)
})

test('WA02: hit-test priority and empty-result fallback', t => {
  let hits = [], fallback = [], calls = []
  replace(t, 'window', {XR8: {XrController: {hitTest: (...args) => { calls.push(args); return args.length === 3 ? fallback : hits }}}})
  const spatial = createPhoneSpatial({}, {})
  const surface = {type: 'DETECTED_SURFACE'}, feature = {type: 'FEATURE_POINT'}, estimated = {type: 'ESTIMATED_SURFACE'}
  for (const [input, expected] of [[[estimated, feature, surface], surface], [[estimated, feature], feature], [[estimated], estimated], [[{type: 'UNKNOWN'}], undefined]]) {
    hits = input; calls = []
    assert.equal(spatial.hitAt(0.2, 0.3), expected)
    assert.equal(calls.length, 1)
  }
  hits = []; fallback = [feature]; calls = []
  assert.equal(spatial.hitAt(0.2, 0.3), feature)
  assert.deepEqual(calls, [[0.2, 0.3], [0.2, 0.3, ['FEATURE_POINT']]])
  fallback = []
  assert.equal(spatial.hitAt(0.2, 0.3), undefined)
})

test('WA03: freeze movement thresholds and owner-specific cancellation', t => {
  let mode = 'simulate', camera = new THREE.PerspectiveCamera()
  const hidden = new Set()
  const shared = {sim: {x: 0, y: 0}, pendingAnnotations: [], $: () => ({classList: {add: x => hidden.add(x)}})}
  const freeze = createPhoneFreeze(shared, {getMode: () => mode, getCamera: () => camera})
  assert.equal(freeze.movedSinceFreeze(), true)
  shared.frozen = {owner: 'A', pose: freeze.snapshotPose()}
  shared.sim.x = 40
  assert.equal(freeze.movedSinceFreeze(), false)
  shared.sim.x = 40.001
  assert.equal(freeze.movedSinceFreeze(), true)
  mode = 'ar'
  shared.frozen.pose = freeze.snapshotPose()
  camera.position.x = 0.12
  assert.equal(freeze.movedSinceFreeze(), false)
  camera.position.x = 0.120001
  assert.equal(freeze.movedSinceFreeze(), true)
  camera.position.x = 0
  camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(8.01))
  assert.equal(freeze.movedSinceFreeze(), true)
  camera = null
  assert.equal(freeze.snapshotPose(), null)
  assert.equal(freeze.movedSinceFreeze(), true)
  shared.pendingFreeze = {owner: 'B'}
  shared.pendingAnnotations = [{from: 'A'}, {from: 'B'}, {from: 'A'}]
  freeze.discardFreeze('A')
  assert.equal(shared.frozen, null)
  assert.equal(shared.pendingFreeze.owner, 'B')
  assert.deepEqual(shared.pendingAnnotations, [{from: 'B'}])
  assert.equal(hidden.has('hidden'), false)
  freeze.discardFreeze()
  assert.equal(shared.pendingFreeze, null)
  assert.deepEqual(shared.pendingAnnotations, [])
  assert.equal(shared.annotationRecoveryTimer, null)
  assert.equal(hidden.has('hidden'), true)
  freeze.discardFreeze('missing')
})

test('WA04: exact 8-degree rotation should remain within freeze tolerance', {todo: 'Quaternion angle rounding exceeds the threshold by about 1.4e-15 radians'}, () => {
  const camera = new THREE.PerspectiveCamera()
  const shared = {frozen: {pose: {position: camera.position.clone(), quaternion: camera.quaternion.clone()}}}
  const freeze = createPhoneFreeze(shared, {getMode: () => 'ar', getCamera: () => camera})
  camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(8))
  assert.equal(freeze.movedSinceFreeze(), false)
})
