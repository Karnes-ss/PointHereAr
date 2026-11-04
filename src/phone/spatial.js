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
        shared.failAnnotation(msg, '暂停的画面和现在的画面对不上，请重新暂停画面；尽量对着有图案或细节的地方')
        return null
      }
      return points
    }
    const shifted = points.map(point => shiftPoint(point, alignment))
    if (!shifted.every(([x, y]) => shared.validPoint(x, y))) {
      shared.failAnnotation(msg, '要指的位置已经不在画面里了，请重新暂停画面')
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
        shared.pill('画面不稳 · 标注先停在原处')
        return
      }
      shared.markers.forEach(marker => { marker.object.visible = false })
      shared.pill('正在识别环境 · 请慢慢移动手机')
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
    shared.pill(missing ? '已识别环境 · 请确认标注位置' : unanchored ? '已识别环境 · 部分标注可能偏移' : shared.markers.length ? '已识别环境 · 正在校准标注' : '已识别环境', !missing && !unanchored)
  }

  return {alignedFrozenPoints, hitAt, anchorNear, updateSpatialMarkers}
}
