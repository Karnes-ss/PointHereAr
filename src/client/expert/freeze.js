import {MSG} from '../../shared/protocol.js'
import {sampleFrame, alignFrames, shiftPoint} from '../ar/frame-alignment.js'

export function createExpertFreeze(shared) {
  shared.frozenId = null
  shared.frozen = false
  shared.freezeWanted = false
  shared.requestedFreezeId = null
  shared.previewFrame = null

  function showLive(release = true) {
    const returning = shared.frozen || shared.freezeWanted
    if (release) shared.releaseAnnotation()
    shared.frozen = false
    shared.resetZoom()
    shared.frozenId = null; shared.freezeWanted = false; shared.requestedFreezeId = null
    shared.frozenArrows = []; shared.gesture = null; shared.queuedGesture = null
    shared.previewFrame = null
    shared.$('freeze-sync').classList.add('hidden')
    shared.$('freeze-stage').classList.add('hidden')
    shared.$('live-video').classList.toggle('hidden', !shared.rtcConnected)
    shared.$('relay-frame').classList.toggle('hidden', shared.rtcConnected)
    shared.$('live-btn').disabled = true
    shared.$('video-status').textContent = shared.rtcConnected ? 'Live' : 'Slow connection, video may be choppy'
    shared.updateLockControls()
    if (release && returning && shared.rtcConnected) shared.resumeVideo?.()
  }

  function showInstantPreview() {
    const video = shared.$('live-video'), relay = shared.$('relay-frame')
    const source = !relay.classList.contains('hidden') && relay.naturalWidth ? relay : video.videoWidth ? video : relay.naturalWidth ? relay : null
    if (!source) return false
    const width = source.videoWidth || source.naturalWidth
    const height = source.videoHeight || source.naturalHeight
    const scale = Math.min(1, 960 / Math.max(width, height))
    const preview = document.createElement('canvas')
    preview.width = Math.round(width * scale)
    preview.height = Math.round(height * scale)
    try {
      preview.getContext('2d').drawImage(source, 0, 0, preview.width, preview.height)
      shared.$('freeze-image').src = preview.toDataURL('image/jpeg', 0.7)
      shared.previewFrame = sampleFrame(preview)
    } catch { return false }
    shared.frozen = true
    shared.frozenArrows = []
    shared.$('freeze-stage').classList.remove('hidden')
    video.classList.add('hidden')
    relay.classList.add('hidden')
    shared.$('live-btn').disabled = false
    shared.$('freeze-sync').classList.remove('hidden')
    shared.$('video-status').textContent = 'Frozen · Loading a sharper image…'
    requestAnimationFrame(shared.syncOverlay)
    return true
  }

  function requestFrozenFrame() {
    shared.cancelVideoResume?.()
    shared.resetZoom()
    shared.freezeWanted = true
    shared.frozenId = null
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    shared.requestedFreezeId = id
    shared.$('freeze-btn').disabled = true
    if (shared.frozen) shared.$('freeze-sync').classList.remove('hidden')
    shared.send({type: MSG.FREEZE_REQUEST, id, kind: 'spatial'})
  }

  async function receiveFrozenFrame(msg) {
    if (!shared.freezeWanted || msg.id !== shared.requestedFreezeId) return
    shared.freezeWanted = false; shared.requestedFreezeId = null
    shared.updateLockControls()
    shared.frozenId = msg.id; shared.frozen = true
    shared.resetZoom()
    shared.frozenArrows = Array.isArray(msg.arrows) ? msg.arrows : []
    shared.$('freeze-image').src = msg.image
    // Keep the still visible until the next relay frame arrives.
    if (!shared.rtcConnected) shared.$('relay-frame').src = msg.image
    shared.$('freeze-stage').classList.remove('hidden')
    shared.$('live-video').classList.add('hidden')
    shared.$('relay-frame').classList.add('hidden')
    shared.$('live-btn').disabled = false
    shared.$('freeze-sync').classList.add('hidden')
    shared.$('video-status').textContent = 'Frozen · Tap where you want to point'
    shared.status(msg.trackingReady === false
      ? 'Frozen, but their phone is still detecting the surroundings. Ask them to point at the target and move slowly, then try again'
      : shared.tool === 'arrow' ? 'Tap to place an arrow or drag one to move it. Ask them to hold their phone still' : 'Drag to draw. Ask them to hold their phone still')
    requestAnimationFrame(shared.syncOverlay)
    if (shared.queuedGesture) {
      const image = shared.$('freeze-image')
      await image.decode()
      if (shared.frozenId !== msg.id || !shared.queuedGesture) return
      const target = shared.queuedGesture.type === 'arrow'
        ? {x: shared.queuedGesture.x, y: shared.queuedGesture.y}
        : shared.queuedGesture.points.reduce((sum, [x, y]) => ({x: sum.x + x / shared.queuedGesture.points.length, y: sum.y + y / shared.queuedGesture.points.length}), {x: 0, y: 0})
      const alignment = alignFrames(shared.previewFrame, sampleFrame(image), target)
      if (!alignment) {
        shared.queuedGesture = null
        shared.drawOverlay()
        shared.status('The image changed and your tap couldn’t be matched. Tap again')
      } else {
        if (shared.queuedGesture.type === 'arrow') {
          [shared.queuedGesture.x, shared.queuedGesture.y] = shiftPoint([shared.queuedGesture.x, shared.queuedGesture.y], alignment)
        } else shared.queuedGesture.points = shared.queuedGesture.points.map(point => shiftPoint(point, alignment))
        if (shared.queuedGesture.type === 'arrow'
          ? shared.queuedGesture.x < 0 || shared.queuedGesture.x > 1 || shared.queuedGesture.y < 0 || shared.queuedGesture.y > 1
          : shared.queuedGesture.points.some(([x, y]) => x < 0 || x > 1 || y < 0 || y > 1)) {
          shared.queuedGesture = null
          shared.drawOverlay()
          shared.status('That spot is out of view. Tap again')
        } else {
          shared.drawOverlay()
          shared.submitGesture(shared.queuedGesture, shared.frozenId)
        }
      }
    }
    shared.previewFrame = null
  }

  return {receiveFrozenFrame, showLive, showInstantPreview, requestFrozenFrame}
}
