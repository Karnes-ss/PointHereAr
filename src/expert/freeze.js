import {MSG} from '../protocol.js'
import {sampleFrame, alignFrames, shiftPoint} from '../frame-alignment.js'

export function createExpertFreeze(shared) {
  shared.frozenId = null
  shared.frozen = false
  shared.freezeWanted = false
  shared.requestedFreezeId = null
  shared.previewFrame = null

  function showLive(release = true) {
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
    shared.$('video-status').textContent = shared.rtcConnected ? '实时画面' : '网络较慢，画面会卡一些'
    shared.updateLockControls()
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
    shared.$('video-status').textContent = '画面已暂停 · 正在获取清晰画面…'
    requestAnimationFrame(shared.syncOverlay)
    return true
  }

  function requestFrozenFrame() {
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
    shared.$('freeze-stage').classList.remove('hidden')
    shared.$('live-video').classList.add('hidden')
    shared.$('relay-frame').classList.add('hidden')
    shared.$('live-btn').disabled = false
    shared.$('freeze-sync').classList.add('hidden')
    shared.$('video-status').textContent = '画面已暂停 · 点一下要指的位置'
    shared.status(msg.trackingReady === false
      ? '画面已暂停，但对方手机还没认准周围环境。请对方对准目标慢慢移动一下，再来标注'
      : shared.tool === 'arrow' ? '点一下放箭头，拖动已有箭头可以调整；请对方先别动手机' : '按住拖动就能画线；请对方先别动手机')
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
        shared.status('画面已更新，刚才那一下没能对准，请在现在的画面上重新点')
      } else {
        if (shared.queuedGesture.type === 'arrow') {
          [shared.queuedGesture.x, shared.queuedGesture.y] = shiftPoint([shared.queuedGesture.x, shared.queuedGesture.y], alignment)
        } else shared.queuedGesture.points = shared.queuedGesture.points.map(point => shiftPoint(point, alignment))
        if (shared.queuedGesture.type === 'arrow'
          ? shared.queuedGesture.x < 0 || shared.queuedGesture.x > 1 || shared.queuedGesture.y < 0 || shared.queuedGesture.y > 1
          : shared.queuedGesture.points.some(([x, y]) => x < 0 || x > 1 || y < 0 || y > 1)) {
          shared.queuedGesture = null
          shared.drawOverlay()
          shared.status('刚才点的位置已经不在画面里了，请重新点')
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
