import {MSG} from '../protocol.js'
import * as THREE from 'three'
import {projectStrokeOnPlane} from '../spatial-stroke.js'
import {dropHeight, reducedMotion} from '../drop.js'

export function createPhoneMarkers(shared, {getScene, getCamera, getMode, getTracking, sendResult}) {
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
      else shared.failAnnotation(msg, '对方手机还没认准周围环境，请对方对准目标慢慢移动一下，再标注')
    }
  }

  function handleAnnotation(msg) {
    if (getMode() === 'ar' && shared.frozen?.id === msg.id && shared.frozen.owner === msg.from && getTracking() !== 'NORMAL'
      && performance.now() - shared.lastNormalTrackingAt < shared.TRACKING_GRACE_MS) {
      shared.pendingAnnotations.push(msg)
      if (!shared.annotationRecoveryTimer) {
        shared.annotationRecoveryTimer = setTimeout(() => shared.flushPendingAnnotations(false), shared.ANNOTATION_RECOVERY_MS)
        shared.status('画面晃了一下，稳定后会自动放上标注')
        sendResult({type: MSG.STATUS, message: '对方手机晃了一下，稳定后会自动放上标注'})
      }
      return
    }
    if (msg.type === MSG.ANNOTATE) shared.annotate(msg)
    else shared.drawStroke(msg)
  }

  function canAnnotate(msg) {
    if (!shared.frozen || msg.id !== shared.frozen.id || msg.from !== shared.frozen.owner) return shared.failAnnotation(msg, '这张画面已经过时了，请重新暂停画面')
    if (getMode() === 'ar' && getTracking() !== 'NORMAL') return shared.failAnnotation(msg, '对方手机没认出周围环境，请让对方对准目标慢慢扫一扫')
    if (shared.movedSinceFreeze()) {
      shared.$('freeze-banner').classList.add('hidden')
      return shared.failAnnotation(msg, '对方手机已经移动，请重新暂停画面再点')
    }
    return true
  }

  function validPoint(x, y) {
    return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1
  }

  function annotate(msg) {
    if (!shared.canAnnotate(msg)) return
    const x = Number(msg.x), y = Number(msg.y)
    if (!shared.validPoint(x, y)) return shared.failAnnotation(msg, '这个位置没点准，请重新点')
    const existing = msg.markerId ? shared.markers.find(marker => marker.id === msg.markerId && marker.type === 'arrow') : null
    if (msg.markerId && !existing) return shared.failAnnotation(msg, '这个箭头已经不在了，请重新暂停画面')
    const markerId = existing?.id || crypto.randomUUID()
    if (getMode() === 'simulate') {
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
      if (!hit?.position) return shared.failAnnotation(msg, '这里没找到能放箭头的表面，换一个有图案、面积大一点的地方试试')
      const next = new THREE.Vector3(hit.position.x, hit.position.y, hit.position.z)
      const anchor = shared.anchorNear(next)
      if (existing) {
        shared.actions.push({author: msg.from, type: 'move', markerId, previous: {position: existing.object.position.clone(), basePosition: existing.basePosition.clone(), anchor: existing.anchor, anchorLastSeen: existing.anchorLastSeen}})
        existing.basePosition.copy(next)
        existing.anchor = anchor
        existing.anchorLastSeen = performance.now()
        existing.object.position.copy(next)
      } else {
        const arrow = shared.makeArrow(shared.nextMarkerNumber++)
        arrow.position.copy(next)
        if (!reducedMotion()) arrow.userData.droppedAt = performance.now()
        getScene().add(arrow)
        shared.markers.push({id: markerId, type: 'arrow', object: arrow, basePosition: next, anchor, anchorLastSeen: performance.now()})
        shared.actions.push({author: msg.from, type: 'add', markerId})
      }
    }
    shared.$('freeze-banner').classList.add('hidden')
    const anchored = getMode() === 'ar' ? !!shared.markers.find(marker => marker.id === markerId)?.anchor : null
    shared.status(anchored === false ? '箭头已放好，但这里能参照的细节较少，手机移动后可能会偏' : '箭头已放好，慢慢移动手机看看它是否还在原处')
    sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: true, count: shared.markers.length, id: msg.id, kind: 'arrow', action: existing ? 'moved' : 'added', markerId, anchored})
  }

  function drawStroke(msg) {
    if (!shared.canAnnotate(msg)) return
    if (!Array.isArray(msg.points) || msg.points.length < 2 || msg.points.length > 120 || !msg.points.every(point => Array.isArray(point) && shared.validPoint(Number(point[0]), Number(point[1])))) {
      return shared.failAnnotation(msg, '这条线没画好，请重新画')
    }
    const markerId = crypto.randomUUID()
    const points = msg.points.map(point => [Number(point[0]), Number(point[1])])
    let kept = points.length
    if (getMode() === 'simulate') {
      shared.markers.push({id: markerId, type: 'stroke', points: points.map(([x, y]) => ({x: x * shared.canvas.width + shared.sim.x, y: y * shared.canvas.height + shared.sim.y}))})
    } else {
      const aligned = shared.alignedFrozenPoints(points, msg)
      if (!aligned) return
      const hits = aligned.map(([x, y]) => shared.hitAt(x, y)?.position).filter(Boolean)
      const projected = projectStrokeOnPlane(aligned, hits, getCamera())
      if (!projected) return shared.failAnnotation(msg, '这条线没能贴到实物上，换一个有图案、面积大一点的平面再画')
      kept = projected.hitCount
      const group = new THREE.Group()
      const center = projected.points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(projected.points.length)
      group.position.copy(center)
      const material = new THREE.MeshBasicMaterial({color: shared.markColor, depthTest: false, depthWrite: false})
      const path = projected.points.map(point => point.clone().sub(center))
      const curve = new THREE.CatmullRomCurve3(path)
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, path.length * 3), 0.006, 5, false), material)
      mesh.renderOrder = 12
      group.add(mesh)
      const anchor = shared.anchorNear(center)
      getScene().add(group)
      shared.markers.push({id: markerId, type: 'stroke', object: group, basePosition: center, anchor, anchorLastSeen: performance.now()})
    }
    shared.actions.push({author: msg.from, type: 'add', markerId})
    shared.$('freeze-banner').classList.add('hidden')
    const anchored = getMode() === 'ar' ? !!shared.markers.find(marker => marker.id === markerId)?.anchor : null
    shared.status(`线条已画好${anchored === false ? '，但这里能参照的细节较少，手机移动后可能会偏' : ''}`)
    sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: true, count: shared.markers.length, id: msg.id, kind: 'stroke', kept, total: points.length, anchored})
  }

  function undo(author) {
    const msg = {from: author}
    const actionIndex = shared.actions.findLastIndex(action => action.author === author)
    const action = actionIndex < 0 ? null : shared.actions.splice(actionIndex, 1)[0]
    if (!action) return sendResult({type: MSG.ANNOTATION_RESULT, to: msg.from, ok: false, reason: '没有可以撤销的了', kind: 'undo'})
    const index = shared.markers.findIndex(marker => marker.id === action.markerId)
    const marker = shared.markers[index]
    if (action.type === 'add' && marker) {
      if (getMode() === 'ar') shared.disposeMarker(marker)
      shared.markers.splice(index, 1)
    } else if (action.type === 'move' && marker) {
      if (getMode() === 'simulate') Object.assign(marker, action.previous)
      else {
        marker.object.position.copy(action.previous.position)
        marker.basePosition.copy(action.previous.basePosition)
        marker.anchor = action.previous.anchor
        marker.anchorLastSeen = action.previous.anchorLastSeen
      }
    }
    shared.status('已撤销上一步')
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
    shared.markers.length = 0
    shared.actions.length = 0
    shared.nextMarkerNumber = 1
    shared.discardFreeze()
  }

  return {failAnnotation, flushPendingAnnotations, handleAnnotation, canAnnotate, validPoint, annotate, drawStroke, undo, disposeMarker, makeArrow, animateDrops, clearMarkers}
}
