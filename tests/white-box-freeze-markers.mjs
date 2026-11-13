import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {createPhoneFreeze} from '../src/phone/freeze.js'
import {createPhoneMarkers} from '../src/phone/markers.js'
import {createPhoneSpatial} from '../src/phone/spatial.js'
import {clock, replaceGlobal, element} from './helpers/white-box.mjs'

function fixture(t) {
  const time = clock(t), sent = [], banner = element()
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100), scene = new THREE.Scene()
  let mode = 'simulate', tracking = 'NORMAL'
  replaceGlobal(t, 'performance', {now: time.now})
  replaceGlobal(t, 'document', {hidden: false, createElement: () => ({width: 0, height: 0,
    toDataURL: () => 'data:image/jpeg;base64,test',
    getContext: () => ({drawImage() {}, getImageData: (x, y, w, h) => ({data: new Uint8Array(w * h * 4)})}),
  })})
  const shared = {canvas: {width: 320, height: 240}, sim: {x: 0, y: 0}, $: () => banner, status() {}, running: true,
    TRACKING_GRACE_MS: 1500, lastNormalTrackingAt: time.now()}
  const dependencies = {getMode: () => mode, getTracking: () => tracking, getCamera: () => camera, getScene: () => scene, sendResult: msg => sent.push(msg)}
  Object.assign(shared, createPhoneMarkers(shared, dependencies), createPhoneFreeze(shared, dependencies))
  t.after(() => shared.discardFreeze())
  return {shared, time, sent, banner, camera, scene, setMode: value => { mode = value }, setTracking: value => { tracking = value }}
}

test('WF01: camera/hidden guards, minimum dimensions, replacement and timeout equality', t => {
  const f = fixture(t), s = f.shared
  s.captureFreeze()
  s.running = false; s.requestFreeze({id: 'off', from: 'A'})
  assert.equal(f.sent.at(-1).ok, false); assert.equal(f.time.timers.size, 0)
  s.running = true; document.hidden = true; s.requestFreeze({id: 'hidden', from: 'A'})
  assert.match(f.sent.at(-1).reason, /switched/)
  document.hidden = false
  s.requestFreeze({id: 'old', from: 'A'})
  const oldCallback = [...f.time.timers.values()][0].fn
  s.canvas.width = 159; s.captureFreeze(); assert.equal(s.pendingFreeze.id, 'old')
  s.canvas.width = 160; s.canvas.height = 119; s.captureFreeze(); assert.equal(s.pendingFreeze.id, 'old')
  s.requestFreeze({id: 'new', from: 'B'})
  oldCallback(); assert.equal(s.pendingFreeze.id, 'new')
  f.time.advance(3999); assert.ok(s.pendingFreeze)
  f.time.advance(1); assert.equal(s.pendingFreeze, null)
  assert.equal(f.sent.at(-1).to, 'B'); assert.equal(f.sent.at(-1).id, 'new')
  assert.equal(f.banner.classList.contains('hidden'), true)
})

for (const mode of ['simulate', 'ar']) test(`WF02/${mode}: capture scales, filters visible arrows and cancels timeout`, t => {
  const f = fixture(t), s = f.shared
  f.setMode(mode); s.canvas = {width: 2560, height: 1920}
  const arrow = (id, x, z = -1) => { const object = new THREE.Object3D(); object.position.set(x, 0, z); return {id, type: 'arrow', x, y: 0, object} }
  s.markers = [arrow('visible', 0), arrow('outside', 3000), {type: 'stroke'}, arrow('behind', 0, 1)]
  s.requestFreeze({id: 'freeze', from: 'A'}); s.captureFreeze()
  const result = f.sent.at(-1)
  assert.equal(result.type, 'frozen-frame'); assert.equal(result.width, 1280); assert.equal(result.height, 960)
  assert.deepEqual(result.arrows.map(a => a.id), mode === 'ar' ? ['visible'] : ['visible', 'behind'])
  assert.equal(s.pendingFreeze, null); assert.equal(s.frozen.owner, 'A')
  assert.equal(f.time.timers.size, 0)
  f.time.advance(4000); assert.equal(f.sent.length, 1)
})

test('WF03: stroke lengths, invalid coordinates and stale owner/id do not mutate markers', t => {
  const f = fixture(t), s = f.shared
  s.frozen = {id: 'F', owner: 'A', pose: {x: 0, y: 0}}
  for (const length of [0, 1, 2, 120, 121]) {
    const count = s.markers.length
    s.drawStroke({id: 'F', from: 'A', points: Array.from({length}, () => [0.5, 0.5])})
    assert.equal(f.sent.at(-1).ok, length >= 2 && length <= 120)
    assert.equal(s.markers.length - count, length >= 2 && length <= 120 ? 1 : 0)
  }
  const count = s.markers.length
  for (const msg of [{id: 'wrong', from: 'A'}, {id: 'F', from: 'B'}]) s.drawStroke({...msg, points: [[0, 0], [1, 1]]})
  for (const points of [null, [[NaN, 0], [1, 1]], [[0, 0], [1.001, 1]], [null, [0, 0]]]) s.drawStroke({id: 'F', from: 'A', points})
  assert.equal(s.markers.length, count)
})

test('WF04: undo scans mixed authors and restores movement before deleting own addition', t => {
  const f = fixture(t), s = f.shared
  const add = (author, x, markerId) => {
    s.frozen = {id: 'F', owner: author, pose: {x: 0, y: 0}}
    s.annotate({id: 'F', from: author, x, y: 0.5, markerId})
  }
  add('A', 0.2); const a = s.markers[0]
  add('B', 0.4); const b = s.markers[1]
  add('A', 0.8, a.id)
  s.undo('A'); assert.equal(a.x, 64); assert.equal(s.markers[1], b)
  s.undo('A'); assert.deepEqual(s.markers, [b])
  s.undo('A'); assert.equal(f.sent.at(-1).ok, false)
  s.undo('B'); assert.deepEqual(s.markers, [])
  assert.deepEqual(s.actions, [])
})

test('WF05: tracking queue flush on recovery/timeout and clear releases each unique resource', t => {
  const f = fixture(t), s = f.shared
  f.setMode('ar'); f.setTracking('LIMITED'); s.frozen = {id: 'F', owner: 'A'}
  const processed = []
  s.annotate = msg => processed.push(msg.id)
  s.handleAnnotation({type: 'annotate', id: 'F', from: 'A'})
  s.handleAnnotation({type: 'annotate', id: 'F', from: 'A'})
  assert.equal(s.pendingAnnotations.length, 2); assert.equal(f.time.timers.size, 1)
  f.setTracking('NORMAL'); s.flushPendingAnnotations(true)
  assert.deepEqual(processed, ['F', 'F']); assert.equal(f.time.timers.size, 0)
  f.setTracking('LIMITED'); s.handleAnnotation({type: 'annotate', id: 'F', from: 'A'})
  f.time.advance(1800); assert.equal(s.pendingAnnotations.length, 0); assert.equal(f.sent.at(-1).ok, false)
  const counts = {geometry: 0, material: 0, map: 0}
  const object = new THREE.Object3D()
  object.geometry = {dispose: () => counts.geometry++}
  object.material = [{dispose: () => counts.material++, map: {dispose: () => counts.map++}}]
  f.scene.add(object); s.markers = [{object}]; s.actions = [{author: 'A'}]
  s.clearMarkers(); s.clearMarkers()
  assert.deepEqual(counts, {geometry: 1, material: 1, map: 1}); assert.equal(f.scene.children.length, 0)
})

test('WF06: untextured alignment movement and rotation guards', t => {
  const f = fixture(t), s = f.shared
  const spatial = createPhoneSpatial(s, {getMode: () => 'ar', getCamera: () => f.camera})
  s.frozen = {frame: null, pose: {position: f.camera.position.clone(), quaternion: f.camera.quaternion.clone()}}
  const points = [[0.5, 0.5]]
  for (const [distance, accepted] of [[0, true], [0.034999, true], [0.035, false], [0.035001, false]]) {
    f.camera.position.x = distance
    assert.equal(spatial.alignedFrozenPoints(points, {from: 'A'}), accepted ? points : null)
  }
  f.camera.position.x = 0
  for (const [angle, accepted] of [[2.49, true], [2.51, false]]) {
    f.camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(angle))
    assert.equal(spatial.alignedFrozenPoints(points, {from: 'A'}), accepted ? points : null)
  }
})
