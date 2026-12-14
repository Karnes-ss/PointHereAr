import {MSG} from '../protocol.js'
import * as THREE from 'three'
import {sampleFrame} from '../frame-alignment.js'
import {encodeJpeg} from './jpeg.js'

export function createPhoneFreeze(shared, {getCamera, getMode, getTracking, sendResult}) {
  shared.FREEZE_WAIT_MS = 4000
  shared.FREEZE_MOVE_METERS = 0.12
  shared.FREEZE_TURN_DEGREES = 8

  function snapshotPose() {
    if (getMode() === 'simulate') return {x: shared.sim.x, y: shared.sim.y}
    return getCamera() ? {position: getCamera().position.clone(), quaternion: getCamera().quaternion.clone()} : null
  }

  function captureFreeze() {
    const request = shared.pendingFreeze
    if (!request || request.encoding) return
    const width = shared.canvas.width || shared.canvas.clientWidth
    const height = shared.canvas.height || shared.canvas.clientHeight
    if (width < 160 || height < 120) return
    const scale = Math.min(1, 1280 / Math.max(width, height))
    const copy = document.createElement('canvas')
    copy.width = Math.round(width * scale)
    copy.height = Math.round(height * scale)
    copy.getContext('2d').drawImage(shared.canvas, 0, 0, copy.width, copy.height)
    // Pose, tracking status and projected handles must describe exactly the
    // captured frame, even if the camera moves before encoding finishes.
    const frozen = {id: request.id, owner: request.owner, pose: shared.snapshotPose(), frame: getMode() === 'ar' ? sampleFrame(copy) : null}
    if (getMode() === 'ar') getCamera().updateMatrixWorld(true)
    const arrows = shared.markers.filter(marker => marker.type === 'arrow').map(marker => {
      if (getMode() === 'simulate') return {id: marker.id, x: (marker.x - shared.sim.x) / width, y: (marker.y - shared.sim.y) / height}
      const projected = marker.object.position.clone().project(getCamera())
      return {id: marker.id, x: (projected.x + 1) / 2, y: (1 - projected.y) / 2, z: projected.z}
    }).filter(arrow => arrow.x >= 0 && arrow.x <= 1 && arrow.y >= 0 && arrow.y <= 1 && (arrow.z === undefined || (arrow.z >= -1 && arrow.z <= 1)))
    const trackingReady = getMode() !== 'ar' || getTracking() === 'NORMAL'
    request.encoding = true
    shared.frozen = null
    encodeJpeg(copy, 0.72, image => {
      if (shared.pendingFreeze !== request) return
      clearTimeout(request.timeout)
      if (!image) return failFreeze(request)
      shared.pendingFreeze = null
      shared.frozen = frozen
      sendResult({type: MSG.FROZEN_FRAME, to: request.owner, id: request.id, kind: 'spatial', image, width: copy.width, height: copy.height, arrows, trackingReady})
      shared.$('freeze-banner').textContent = 'They’re annotating. Hold your phone still'
      shared.status('Image sent. Hold your phone still')
    })
  }

  function failFreeze(request) {
    if (shared.pendingFreeze !== request) return
    shared.pendingFreeze = null
    shared.$('freeze-banner').classList.add('hidden')
    const reason = 'Couldn’t get a camera frame. Reopen the camera and try again'
    shared.status(reason)
    sendResult({type: MSG.FREEZE_RESULT, to: request.owner, id: request.id, ok: false, reason})
  }

  function movedSinceFreeze() {
    if (!shared.frozen?.pose) return true
    if (getMode() === 'simulate') return Math.hypot(shared.sim.x - shared.frozen.pose.x, shared.sim.y - shared.frozen.pose.y) > 40
    if (!getCamera()) return true
    // Quaternion angle calculation can round an exact boundary slightly upward.
    return getCamera().position.distanceTo(shared.frozen.pose.position) > shared.FREEZE_MOVE_METERS || getCamera().quaternion.angleTo(shared.frozen.pose.quaternion) > THREE.MathUtils.degToRad(shared.FREEZE_TURN_DEGREES) + 1e-12
  }

  function requestFreeze(msg) {
    if (!shared.running) return sendResult({type: MSG.FREEZE_RESULT, to: msg.from, id: msg.id, ok: false, reason: 'The camera isn’t on yet'})
    // A hidden page stops drawing frames, so waiting would only time out; tell both sides why right away
    if (document.hidden) {
      shared.status('They tried to pause the view, but this page wasn’t in front. Keep this page open')
      return sendResult({type: MSG.FREEZE_RESULT, to: msg.from, id: msg.id, ok: false, reason: 'Their phone switched apps or locked. Ask them to return to the page'})
    }
    if (shared.pendingFreeze) clearTimeout(shared.pendingFreeze.timeout)
    const request = {id: msg.id, owner: msg.from}
    request.timeout = setTimeout(() => failFreeze(request), shared.FREEZE_WAIT_MS)
    shared.pendingFreeze = request
    shared.$('freeze-banner').classList.remove('hidden')
    shared.$('freeze-banner').textContent = 'They’re annotating. Hold your phone still'
    shared.status('Capturing image. Hold your phone still')
  }

  function discardFreeze(owner) {
    if (!owner || shared.pendingFreeze?.owner === owner) {
      clearTimeout(shared.pendingFreeze?.timeout); shared.pendingFreeze = null
    }
    if (!owner || shared.frozen?.owner === owner) {
      if (shared.frozen) shared.refreshLiveView?.()
      shared.frozen = null
    }
    shared.pendingAnnotations = shared.pendingAnnotations.filter(msg => owner && msg.from !== owner)
    if (!shared.pendingAnnotations.length) {
      clearTimeout(shared.annotationRecoveryTimer); shared.annotationRecoveryTimer = null
    }
    if (!shared.pendingFreeze && !shared.frozen) shared.$('freeze-banner').classList.add('hidden')
  }

  return {requestFreeze, snapshotPose, captureFreeze, movedSinceFreeze, discardFreeze}
}
