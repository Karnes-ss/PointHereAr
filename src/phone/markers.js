import {MSG} from '../protocol.js'
import * as THREE from 'three'
import {projectStrokeOnPlane} from '../spatial-stroke.js'
import {dropHeight, reducedMotion} from '../drop.js'

// Marks are sized for the distance they are placed at, so a screw up close and a machine across the
// room both get a mark of about the same size on screen. The geometry below suits a target 2.2 m
// away (an arrow about an eighth of the view's height); the size then stays fixed on the object.
const SIZE_REFERENCE_METERS = 2.2

export function createPhoneMarkers(shared, {getScene, getCamera, getMode, getTracking, sendResult}) {
  const sizeFor = position => Math.min(3, Math.max(0.1, getCamera().position.distanceTo(position) / SIZE_REFERENCE_METERS))
  shared.frozen = undefined
  shared.pendingFreeze = undefined
  shared.ANNOTATION_RECOVERY_MS = 1800
  shared.markers = []
  shared.actions = []
  shared.nextMarkerNumber = 1
  shared.pendingAnnotations = []
  shared.annotationRecoveryTimer = null
  shared.DROP_FALL = 0.07

  function failAnnotation(msg, reason) {
    sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: false, reason, id: msg.id})
    shared.status(reason)
  }

  function flushPendingAnnotations(recovered) {
    clearTimeout(shared.annotationRecoveryTimer)
    shared.annotationRecoveryTimer = null
    const queued = shared.pendingAnnotations.splice(0)
    for (const msg of queued) {
      if (recovered) shared.handleAnnotation(msg)
      else shared.failAnnotation(msg, 'Their phone is still detecting the surroundings. Ask them to point at the target and move slowly, then try again')
    }
  }

  function handleAnnotation(msg) {
    if (getMode() === 'ar' && shared.frozen?.id === msg.id && shared.frozen.owner === msg.from && getTracking() !== 'NORMAL'
      && performance.now() - shared.lastNormalTrackingAt < shared.TRACKING_GRACE_MS) {
      shared.pendingAnnotations.push(msg)
      if (!shared.annotationRecoveryTimer) {
        shared.annotationRecoveryTimer = setTimeout(() => shared.flushPendingAnnotations(false), shared.ANNOTATION_RECOVERY_MS)
        shared.status('The camera shook. The annotation is placed once it steadies')
        sendResult({type: MSG.STATUS, message: 'Their phone shook. The annotation is placed once it steadies'})
      }
      return
    }
    if (msg.type === MSG.ANNOTATE) shared.annotate(msg)
    else shared.drawStroke(msg)
  }

  function canAnnotate(msg) {
    if (!shared.frozen || msg.id !== shared.frozen.id || msg.from !== shared.frozen.owner) return shared.failAnnotation(msg, 'This image is out of date. Freeze again')
    if (getMode() === 'ar' && getTracking() !== 'NORMAL') return shared.failAnnotation(msg, 'Their phone can’t detect the surroundings. Ask them to scan the target slowly')
    if (shared.movedSinceFreeze()) {
      shared.$('freeze-banner').classList.add('hidden')
      return shared.failAnnotation(msg, 'Their phone moved. Freeze again and tap')
    }
    return true
  }

  function validPoint(x, y) {
    return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1
  }

  function annotate(msg) {
    if (!shared.canAnnotate(msg)) return
    const x = Number(msg.x), y = Number(msg.y)
    if (!shared.validPoint(x, y)) return shared.failAnnotation(msg, 'Invalid position. Tap again')
    const existing = msg.markerId ? shared.markers.find(marker => marker.id === msg.markerId && marker.type === 'arrow') : null
    if (msg.markerId && !existing) return shared.failAnnotation(msg, 'That arrow no longer exists. Freeze again')
    const markerId = existing?.id || crypto.randomUUID()
    if (getMode() === 'simulate') {
      shared.sim.dirty = true
      const next = {x: x * shared.canvas.width + shared.sim.x, y: y * shared.canvas.height + shared.sim.y}
      if (existing) {
        shared.actions.push({author: msg.from, type: 'move', markerId, previous: {x: existing.x, y: existing.y}})
        Object.assign(existing, next)
      } else {
        shared.markers.push({id: markerId, type: 'arrow', number: shared.nextMarkerNumber++, ...next, droppedAt: reducedMotion() ? null : performance.now()})
        shared.actions.push({author: msg.from, type: 'add', markerId})
      }
    } else {
      const aligned = shared.alignedFrozenPoints([[x, y]], msg)
      if (!aligned) return
      const hit = shared.hitAt(...aligned[0])
      if (!hit?.position) return shared.failAnnotation(msg, 'No surface found here. Try a larger, textured area')
      const next = new THREE.Vector3(hit.position.x, hit.position.y, hit.position.z)
      const anchor = shared.anchorNear(next)
      const scale = sizeFor(next)
      if (existing) {
        shared.actions.push({author: msg.from, type: 'move', markerId, previous: {position: existing.object.position.clone(), basePosition: existing.basePosition.clone(), anchor: existing.anchor, anchorLastSeen: existing.anchorLastSeen, scale: existing.object.scale.x}})
        existing.basePosition.copy(next)
        existing.anchor = anchor
        existing.anchorLastSeen = performance.now()
        existing.object.position.copy(next)
        existing.object.scale.setScalar(scale)
      } else {
        const arrow = shared.makeArrow(shared.nextMarkerNumber++)
        arrow.position.copy(next)
        arrow.scale.setScalar(scale)
        if (!reducedMotion()) arrow.userData.droppedAt = performance.now()
        getScene().add(arrow)
        shared.markers.push({id: markerId, type: 'arrow', object: arrow, basePosition: next, anchor, anchorLastSeen: performance.now()})
        shared.actions.push({author: msg.from, type: 'add', markerId})
      }
    }
    shared.$('freeze-banner').classList.add('hidden')
    const anchored = getMode() === 'ar' ? !!shared.markers.find(marker => marker.id === markerId)?.anchor : null
    shared.status(anchored === false ? 'Arrow placed. This area has little texture, so it may drift' : 'Arrow placed. Move your phone slowly to check it stays in place')
    // The viewer switches to live on success. Let video travel alongside the
    // result, keeping the lock and snapshot until the actual release arrives.
    shared.frozen.liveFrameDue = true
    sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: true, count: shared.markers.length, id: msg.id, kind: 'arrow', action: existing ? 'moved' : 'added', markerId, anchored})
  }

  function drawStroke(msg) {
    if (!shared.canAnnotate(msg)) return
    if (!Array.isArray(msg.points) || msg.points.length < 2 || msg.points.length > 120 || !msg.points.every(point => Array.isArray(point) && shared.validPoint(Number(point[0]), Number(point[1])))) {
      return shared.failAnnotation(msg, 'Couldn’t read that line. Draw it again')
    }
    const markerId = crypto.randomUUID()
    const points = msg.points.map(point => [Number(point[0]), Number(point[1])])
    let kept = points.length
    if (getMode() === 'simulate') {
      shared.sim.dirty = true
      shared.markers.push({id: markerId, type: 'stroke', points: points.map(([x, y]) => ({x: x * shared.canvas.width + shared.sim.x, y: y * shared.canvas.height + shared.sim.y}))})
    } else {
      const aligned = shared.alignedFrozenPoints(points, msg)
      if (!aligned) return
      const hits = aligned.map(([x, y]) => shared.hitAt(x, y)?.position).filter(Boolean)
      const projected = projectStrokeOnPlane(aligned, hits, getCamera())
      if (!projected) return shared.failAnnotation(msg, 'The line couldn’t be attached to a surface. Try a larger, textured area')
      kept = projected.hitCount
      const group = new THREE.Group()
      const center = projected.points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(projected.points.length)
      group.position.copy(center)
      const material = new THREE.MeshBasicMaterial({color: shared.markColor, depthTest: false, depthWrite: false})
      const path = projected.points.map(point => point.clone().sub(center))
      const curve = new THREE.CatmullRomCurve3(path)
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, path.length * 3), 0.006 * sizeFor(center), 5, false), material)
      mesh.renderOrder = 12
      group.add(mesh)
      const anchor = shared.anchorNear(center)
      getScene().add(group)
      shared.markers.push({id: markerId, type: 'stroke', object: group, basePosition: center, anchor, anchorLastSeen: performance.now()})
    }
    shared.actions.push({author: msg.from, type: 'add', markerId})
    shared.$('freeze-banner').classList.add('hidden')
    const anchored = getMode() === 'ar' ? !!shared.markers.find(marker => marker.id === markerId)?.anchor : null
    shared.status(`Line placed${anchored === false ? '. This area has little texture, so it may drift' : ''}`)
    sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: true, count: shared.markers.length, id: msg.id, kind: 'stroke', kept, total: points.length, anchored})
  }

  function undo(author) {
    const msg = {from: author}
    const actionIndex = shared.actions.findLastIndex(action => action.author === author)
    const action = actionIndex < 0 ? null : shared.actions.splice(actionIndex, 1)[0]
    if (!action) return sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: false, reason: 'Nothing to undo', kind: 'undo'})
    const index = shared.markers.findIndex(marker => marker.id === action.markerId)
    const marker = shared.markers[index]
    if (action.type === 'add' && marker) {
      if (getMode() === 'ar') shared.disposeMarker(marker)
      shared.markers.splice(index, 1)
    } else if (action.type === 'move' && marker) {
      if (getMode() === 'simulate') Object.assign(marker, action.previous)
      else {
        marker.object.position.copy(action.previous.position)
        marker.object.scale.setScalar(action.previous.scale)
        marker.basePosition.copy(action.previous.basePosition)
        marker.anchor = action.previous.anchor
        marker.anchorLastSeen = action.previous.anchorLastSeen
      }
    }
    if (getMode() === 'simulate') shared.sim.dirty = true
    shared.status('Undone')
    sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: true, kind: 'undo', count: shared.markers.length})
  }

  function disposeMarker(marker) {
    getScene().remove(marker.object)
    marker.object.traverse(object => {
      object.geometry?.dispose()
      const materials = Array.isArray(object.material) ? object.material : [object.material]
      materials.forEach(material => {
        material?.map?.dispose()
        material?.dispose()
      })
    })
  }

  function makeArrow(number) {
    const group = new THREE.Group()
    const mark = new THREE.MeshBasicMaterial({color: shared.markColor, depthTest: false})
    const white = new THREE.MeshBasicMaterial({color: 0xffffff, depthTest: false})
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.13, 12), mark)
    shaft.position.y = 0.13
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.075, 20), mark)
    tip.rotation.z = Math.PI
    tip.position.y = 0.035
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.017, 12, 12), white)
    dot.position.y = 0.008
    const badgeCanvas = document.createElement('canvas')
    badgeCanvas.width = badgeCanvas.height = 128
    const ctx = badgeCanvas.getContext('2d')
    ctx.fillStyle = shared.markCss; ctx.beginPath(); ctx.arc(64, 64, 56, 0, 2 * Math.PI); ctx.fill()
    ctx.fillStyle = 'white'; ctx.font = 'bold 72px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(number), 64, 69)
    const badge = new THREE.Sprite(new THREE.SpriteMaterial({map: new THREE.CanvasTexture(badgeCanvas), depthTest: false}))
    badge.position.y = 0.25; badge.scale.set(0.12, 0.12, 1)
    // The body sits in its own group so the drop moves it while the group keeps the contact point
    const body = new THREE.Group()
    body.add(shaft, tip, dot, badge)
    group.add(body)
    group.userData.body = body
    group.traverse(object => { object.renderOrder = 10 })
    return group
  }

  function animateDrops() {
    const now = performance.now()
    for (const marker of shared.markers) {
      const data = marker.object?.userData
      if (!data?.droppedAt) continue
      const height = dropHeight(now - data.droppedAt)
      data.body.position.y = height * shared.DROP_FALL
      if (!height && now - data.droppedAt >= 1000) data.droppedAt = null
    }
  }

  function clearMarkers() {
    if (getMode() === 'ar') shared.markers.forEach(shared.disposeMarker)
    if (getMode() === 'simulate') shared.sim.dirty = true
    shared.markers.length = 0
    shared.actions.length = 0
    shared.nextMarkerNumber = 1
    shared.discardFreeze()
  }

  return {failAnnotation, flushPendingAnnotations, handleAnnotation, canAnnotate, validPoint, annotate, drawStroke, undo, disposeMarker, makeArrow, animateDrops, clearMarkers}
}
