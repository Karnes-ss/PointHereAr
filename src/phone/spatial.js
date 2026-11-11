import * as THREE from 'three'
import {createFeatureAnchor, estimateAnchorOffset} from '../feature-anchor.js'
import {sampleFrame, alignFrames, shiftPoint} from '../frame-alignment.js'

export function createPhoneSpatial(shared, {getCamera, getMode, getTracking}) {
  shared.TRACKING_GRACE_MS = 1500
  shared.UNTEXTURED_MOVE_METERS = 0.035
  shared.UNTEXTURED_TURN_DEGREES = 2.5
  shared.MAX_ANCHOR_JUMP_METERS = 0.12
  shared.lastNormalTrackingAt = 0

  function alignedFrozenPoints(points, msg) {
    if (getMode() !== 'ar') return points
    const center = points.reduce((sum, [x, y]) => ({x: sum.x + x, y: sum.y + y}), {x: 0, y: 0})
    center.x /= points.length; center.y /= points.length
    const alignment = alignFrames(shared.frozen.frame, sampleFrame(shared.canvas), center)
    if (!alignment) {
      const still = getCamera().position.distanceTo(shared.frozen.pose.position) < shared.UNTEXTURED_MOVE_METERS
        && getCamera().quaternion.angleTo(shared.frozen.pose.quaternion) < THREE.MathUtils.degToRad(shared.UNTEXTURED_TURN_DEGREES)
      if (!still) {
        shared.failAnnotation(msg, 'The paused frame no longer matches the view. Pause again, ideally on something with pattern or detail')
        return null
      }
      return points
    }
    const shifted = points.map(point => shiftPoint(point, alignment))
    if (!shifted.every(([x, y]) => shared.validPoint(x, y))) {
      shared.failAnnotation(msg, 'That spot is no longer in view. Please pause again')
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
        shared.pill('Unsteady · Marks held in place')
        return
      }
      shared.markers.forEach(marker => { marker.object.visible = false })
      shared.pill('Recognizing surroundings · Move the phone slowly')
      return
    }
    shared.lastNormalTrackingAt = now
    let missing = false, unanchored = false
    for (const marker of shared.markers) {
      if (!marker.anchor) {
        marker.object.visible = true
        unanchored = true
        continue
      }
      const offset = estimateAnchorOffset(marker.anchor, shared.worldPoints)
      if (offset && now - shared.lastWorldPointsAt < 750) {
        const target = marker.basePosition.clone().add(new THREE.Vector3(offset.x, offset.y, offset.z))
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
    shared.pill(missing ? 'Surroundings recognized · Check the marks' : unanchored ? 'Surroundings recognized · Some marks may drift' : shared.markers.length ? 'Surroundings recognized · Adjusting marks' : 'Surroundings recognized', !missing && !unanchored)
  }

  return {alignedFrozenPoints, hitAt, anchorNear, updateSpatialMarkers}
}
