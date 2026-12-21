import * as THREE from 'three'
import {createFeatureAnchor, estimateAnchorOffset} from '../ar/feature-anchor.js'
import {sampleFrame, alignFrames, shiftPoint} from '../ar/frame-alignment.js'

export function createPhoneSpatial(shared, {getCamera, getMode, getTracking}) {
  shared.TRACKING_GRACE_MS = 1500
  shared.UNTEXTURED_MOVE_METERS = 0.035
  shared.UNTEXTURED_TURN_DEGREES = 2.5
  shared.MAX_ANCHOR_JUMP_METERS = 0.12
  shared.lastNormalTrackingAt = 0
  const scratch = {xs: [], ys: [], zs: [], sorted: []}
  const target = new THREE.Vector3()

  function alignedFrozenPoints(points, msg) {
    if (getMode() !== 'ar') return points
    const center = points.reduce((sum, [x, y]) => ({x: sum.x + x, y: sum.y + y}), {x: 0, y: 0})
    center.x /= points.length; center.y /= points.length
    const alignment = alignFrames(shared.frozen.frame, sampleFrame(shared.canvas), center)
    if (!alignment) {
      const still = getCamera().position.distanceTo(shared.frozen.pose.position) < shared.UNTEXTURED_MOVE_METERS
        && getCamera().quaternion.angleTo(shared.frozen.pose.quaternion) < THREE.MathUtils.degToRad(shared.UNTEXTURED_TURN_DEGREES)
      if (!still) {
        shared.failAnnotation(msg, 'The frozen image no longer matches the camera. Freeze again, ideally on a textured area')
        return null
      }
      return points
    }
    const shifted = points.map(point => shiftPoint(point, alignment))
    if (!shifted.every(([x, y]) => shared.validPoint(x, y))) {
      shared.failAnnotation(msg, 'That spot is out of view. Freeze again')
      return null
    }
    return shifted
  }

  function hitAt(x, y) {
    let hits = window.XR8.XrController.hitTest(x, y)
    if (!hits.length) hits = window.XR8.XrController.hitTest(x, y, ['FEATURE_POINT'])
    return hits.find(item => item.type === 'DETECTED_SURFACE') || hits.find(item => item.type === 'FEATURE_POINT') || hits.find(item => item.type === 'ESTIMATED_SURFACE')
  }

  function anchorNear(position) {
    return performance.now() - shared.lastWorldPointsAt < 750 ? createFeatureAnchor(position, shared.worldPoints) : null
  }

  function updateSpatialMarkers() {
    if (getMode() !== 'ar') return
    const now = performance.now()
    if (getTracking() !== 'NORMAL') {
      if (shared.markers.length && now - shared.lastNormalTrackingAt < shared.TRACKING_GRACE_MS) {
        shared.pill('Unstable · Annotations paused')
        return
      }
      shared.markers.forEach(marker => { marker.object.visible = false })
      shared.pill('Detecting surroundings · Move slowly')
      return
    }
    shared.lastNormalTrackingAt = now
    const fresh = now - shared.lastWorldPointsAt < 750
    let missing = false, unanchored = false
    for (const marker of shared.markers) {
      if (!marker.anchor) {
        marker.object.visible = true
        unanchored = true
        continue
      }
      const offset = fresh && estimateAnchorOffset(marker.anchor, shared.worldPoints, scratch)
      if (offset) {
        target.copy(marker.basePosition).add(offset)
        if (marker.object.position.distanceTo(target) > shared.MAX_ANCHOR_JUMP_METERS) {
          marker.object.visible = true
          missing = true
          continue
        }
        marker.object.position.lerp(target, 0.2)
        marker.object.visible = true
        marker.anchorLastSeen = now
      } else {
        marker.object.visible = true
        if (now - marker.anchorLastSeen > 1200) missing = true
      }
    }
    shared.pill(missing ? 'Tracking · Check annotations' : unanchored ? 'Tracking · Some annotations may drift' : shared.markers.length ? 'Tracking · Adjusting annotations' : 'Tracking', !missing && !unanchored)
  }

  return {alignedFrozenPoints, hitAt, anchorNear, updateSpatialMarkers}
}
