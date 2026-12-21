import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {createPhoneFreeze} from '../../src/client/phone/freeze.js'
import {createPhoneMarkers} from '../../src/client/phone/markers.js'
import {createPhoneSpatial} from '../../src/client/phone/spatial.js'
import {clock, replaceGlobal, element} from '../helpers/white-box.mjs'

function fixture(t) {
  const time = clock(t), sent = [], banner = element()
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100), scene = new THREE.Scene()
  let mode = 'simulate', tracking = 'NORMAL'
  replaceGlobal(t, 'performance', {now: time.now})
  replaceGlobal(t, 'document', {hidden: false, createElement: () => ({width: 0, height: 0,
    toDataURL: () => 'data:image/jpeg;base64,test',
    getContext: () => ({drawImage() {}, beginPath() {}, arc() {}, fill() {}, fillText() {},
      getImageData: (x, y, w, h) => ({data: new Uint8Array(w * h * 4)})}),
  })})
  const shared = {canvas: {width: 320, height: 240}, sim: {x: 0, y: 0}, $: () => banner, status() {}, running: true,
    TRACKING_GRACE_MS: 1500, lastNormalTrackingAt: time.now(), markColor: 0xff5522, markCss: '#ff5522'}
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

test('async JPEG keeps the original pose and ignores superseded, discarded and timed-out frames', t => {
  const f = fixture(t), s = f.shared, jobs = []
  const create = document.createElement
  document.createElement = () => ({...create(), toBlob: (done, type, quality) => {
    assert.deepEqual([type, quality], ['image/jpeg', 0.72])
    jobs.push(done)
  }})
  replaceGlobal(t, 'FileReader', class {
    readAsDataURL(blob) { this.result = 'data:image/jpeg;base64,' + blob; this.onload() }
  })
  const start = id => {
    s.requestFreeze({id, from: 'A'})
    s.captureFreeze(); s.captureFreeze()
  }
  start('old'); start('new')
  assert.equal(jobs.length, 2)
  s.sim.x = 50
  jobs[1]('new'); jobs[0]('old')
  assert.equal(s.frozen.id, 'new')
  assert.equal(s.frozen.pose.x, 0)
  assert.equal(s.movedSinceFreeze(), true)
  assert.equal(f.sent.length, 1)
  start('cancel'); s.discardFreeze('A'); jobs[2]('cancel')
  assert.equal(f.sent.length, 1)
  start('timeout'); f.time.advance(4000); jobs[3]('timeout')
  assert.equal(f.sent.length, 2)
  assert.equal(f.sent.at(-1).ok, false)
  start('failed'); jobs[4](null)
  assert.equal(f.sent.at(-1).ok, false)
  assert.equal(f.sent.at(-1).id, 'failed')
  assert.equal(s.pendingFreeze, null)
  assert.equal(f.time.timers.size, 0)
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

for (const [distance, scale] of [[0.01, 0.1], [2.2, 1], [22, 3]]) test(`WF07/${distance}m: AR arrow scale clamps and undo restores all spatial state`, t => {
  const f = fixture(t), s = f.shared
  f.setMode('ar'); replaceGlobal(t, 'matchMedia', () => ({matches: false}))
  let hit = {position: {x: 0, y: 0, z: -distance}}
  s.alignedFrozenPoints = points => points; s.hitAt = () => hit; s.anchorNear = () => ({references: ['original']})
  s.movedSinceFreeze = () => false; s.frozen = {id: 'F', owner: 'A'}
  const msg = {id: 'F', from: 'A', x: 0.5, y: 0.5}
  s.annotate(msg)
  const marker = s.markers[0], original = {position: marker.object.position.clone(), anchor: marker.anchor, at: marker.anchorLastSeen}
  assert.equal(marker.object.scale.x, scale); assert.equal(f.scene.children.length, 1)
  assert.equal(f.sent.at(-1).anchored, true); assert.equal(f.sent.at(-1).action, 'added')
  const number = s.nextMarkerNumber
  f.time.advance(100); hit = {position: {x: 0.2, y: 0.1, z: -4.4}}; s.anchorNear = () => null
  s.annotate({...msg, markerId: marker.id})
  assert.equal(s.markers.length, 1); assert.equal(s.nextMarkerNumber, number)
  assert.equal(marker.anchor, null); assert.equal(f.sent.at(-1).action, 'moved')
  assert.notEqual(marker.object.scale.x, scale)
  s.undo('A')
  assert.ok(marker.object.position.equals(original.position)); assert.ok(marker.basePosition.equals(original.position))
  assert.equal(marker.object.scale.x, scale); assert.equal(marker.anchor, original.anchor); assert.equal(marker.anchorLastSeen, original.at)
  const resources = []
  marker.object.traverse(object => {
    for (const resource of [object.geometry, object.material, object.material?.map]) if (resource && !resources.includes(resource)) resources.push(resource)
  })
  const disposed = new Set()
  resources.forEach(resource => resource.addEventListener('dispose', () => disposed.add(resource)))
  s.undo('A')
  assert.equal(s.markers.length, 0); assert.equal(f.scene.children.length, 0)
  assert.equal(disposed.size, resources.length, 'Removing the arrow releases geometry, materials and badge texture')
})

test('WF08: AR failures leave geometry and undo history unchanged', t => {
  const f = fixture(t), s = f.shared
  f.setMode('ar'); s.movedSinceFreeze = () => false
  s.frozen = {id: 'F', owner: 'A'}; s.alignedFrozenPoints = points => points
  s.hitAt = () => null
  const msg = {id: 'F', from: 'A', x: 0.5, y: 0.5}
  s.annotate(msg); assert.match(f.sent.at(-1).reason, /No surface/)
  s.annotate({...msg, markerId: 'removed'}); assert.match(f.sent.at(-1).reason, /no longer exists/)
  s.drawStroke({...msg, points: [[0, 0], [1, 1]]}); assert.match(f.sent.at(-1).reason, /surface/)
  s.alignedFrozenPoints = () => null
  const count = f.sent.length
  s.annotate(msg); s.drawStroke({...msg, points: [[0, 0], [1, 1]]})
  assert.equal(f.sent.length, count, 'Alignment failure is reported by the alignment module, without a second result')
  assert.deepEqual(s.actions, []); assert.deepEqual(s.markers, []); assert.equal(f.scene.children.length, 0)
  f.setTracking('LIMITED'); s.annotate(msg); assert.match(f.sent.at(-1).reason, /surroundings/)
  f.setTracking('NORMAL'); s.movedSinceFreeze = () => true; s.annotate(msg)
  assert.match(f.sent.at(-1).reason, /phone moved/); assert.equal(f.banner.classList.contains('hidden'), true)
})

test('WF09: AR stroke interpolates missing hits, preserves point count and disposes on clear', t => {
  const f = fixture(t), s = f.shared
  f.setMode('ar'); s.movedSinceFreeze = () => false; s.frozen = {id: 'F', owner: 'A'}
  s.alignedFrozenPoints = points => points; s.anchorNear = () => null
  s.hitAt = x => x === 0.5 ? null : {position: {x: 0, y: 0, z: -2}}
  s.drawStroke({id: 'F', from: 'A', points: [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]]})
  assert.equal(s.markers.length, 1); assert.equal(f.scene.children.length, 1)
  assert.deepEqual({kept: f.sent.at(-1).kept, total: f.sent.at(-1).total, anchored: f.sent.at(-1).anchored}, {kept: 2, total: 3, anchored: false})
  const marker = s.markers[0]
  assert.ok(Math.abs(marker.basePosition.z + 2) < 1e-9)
  const mesh = marker.object.children[0]
  const disposed = []
  mesh.geometry.addEventListener('dispose', () => disposed.push('geometry'))
  mesh.material.addEventListener('dispose', () => disposed.push('material'))
  s.clearMarkers()
  assert.deepEqual(disposed, ['geometry', 'material']); assert.equal(f.scene.children.length, 0)
  assert.deepEqual(s.actions, []); assert.equal(s.nextMarkerNumber, 1)
})

test('WF10: drop animation changes only arrow body and settles after one second', t => {
  const f = fixture(t), s = f.shared
  const arrow = s.makeArrow(1); arrow.position.set(1, 2, 3); arrow.userData.droppedAt = f.time.now()
  s.markers = [{object: arrow}, {type: 'stroke'}, {object: new THREE.Group()}]
  s.animateDrops(); assert.equal(arrow.userData.body.position.y, s.DROP_FALL)
  assert.deepEqual(arrow.position.toArray(), [1, 2, 3])
  f.time.advance(1000); s.animateDrops()
  assert.equal(arrow.userData.body.position.y, 0); assert.equal(arrow.userData.droppedAt, null)
  s.disposeMarker({object: arrow})
})

test('WF11: exact tracking-grace deadline rejects instead of queueing stale annotation', t => {
  const f = fixture(t), s = f.shared
  f.setMode('ar'); f.setTracking('LIMITED'); s.frozen = {id: 'F', owner: 'A'}
  f.time.advance(1499); s.handleAnnotation({type: 'annotate', id: 'F', from: 'A', x: 0.5, y: 0.5})
  assert.equal(s.pendingAnnotations.length, 1)
  s.discardFreeze('A'); assert.equal(s.pendingAnnotations.length, 0); assert.equal(f.time.timers.size, 0)
  s.frozen = {id: 'F2', owner: 'A'}; f.time.advance(1)
  s.handleAnnotation({type: 'annotate', id: 'F2', from: 'A', x: 0.5, y: 0.5})
  assert.equal(s.pendingAnnotations.length, 0); assert.equal(f.sent.at(-1).ok, false)
  assert.equal(f.sent.at(-1).id, 'F2'); assert.deepEqual(s.markers, [])
})
