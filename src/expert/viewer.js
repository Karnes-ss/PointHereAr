import {watchGlassTone, coverRect, containRect} from '../glass-tone.js'

export function createExpertViewer(shared) {
  shared.sourceSize = source => [source.videoWidth || source.naturalWidth, source.videoHeight || source.naturalHeight]
  shared.ambient = shared.$('ambient')
  shared.ambientContext = shared.ambient.getContext('2d')
  shared.fullscreenButton = shared.$('fullscreen-btn')

  function visibleSource() {
    const image = shared.$('freeze-image'), video = shared.$('live-video'), relay = shared.$('relay-frame')
    if (!shared.$('freeze-stage').classList.contains('hidden') && image.naturalWidth) return image
    if (!video.classList.contains('hidden') && video.videoWidth) return video
    if (!relay.classList.contains('hidden') && relay.naturalWidth) return relay
    return null
  }

  function bindExpertViewer() {
    // The relay and freeze elements are reused for successive images. Track
    // successful loads instead of comparing their large data URLs on each tick.
    let stillSource = null, revision = 0
    for (const id of ['freeze-image', 'relay-frame']) {
      const image = shared.$(id)
      image.addEventListener('load', () => {
        if (image === stillSource) stillSource = null
      })
    }
    setInterval(() => {
      if (document.hidden || document.body.dataset.stage !== 'session' || !innerWidth || !innerHeight) return
      const source = shared.visibleSource()
      shared.ambient.classList.toggle('on', !!source)
      if (!source) return
      const width = 64, height = Math.max(1, Math.round(64 * innerHeight / innerWidth))
      if (source === stillSource && shared.ambient.width === width && shared.ambient.height === height) return
      stillSource = null
      if (shared.ambient.width !== width) shared.ambient.width = width
      if (shared.ambient.height !== height) shared.ambient.height = height
      const [sourceWidth, sourceHeight] = shared.sourceSize(source)
      const rect = coverRect(sourceWidth, sourceHeight, width, height)
      try {
        shared.ambientContext.drawImage(source, rect.x, rect.y, rect.w, rect.h)
        if (source.complete) {
          stillSource = source
          revision++
        }
      } catch {}
    }, 120)
    watchGlassTone((context, width, height) => {
      if (document.body.dataset.stage !== 'session') return false
      const source = shared.visibleSource()
      if (!source) return
      context.drawImage(shared.ambient, 0, 0, width, height)
      context.fillStyle = 'rgba(0, 0, 0, 0.28)'
      context.fillRect(0, 0, width, height)
      const box = source.getBoundingClientRect()
      const [sourceWidth, sourceHeight] = shared.sourceSize(source)
      const shown = source === shared.$('freeze-image') ? {x: 0, y: 0, w: box.width, h: box.height} : containRect(sourceWidth, sourceHeight, box.width, box.height)
      const kx = width / innerWidth, ky = height / innerHeight
      context.drawImage(source, (box.left + shown.x) * kx, (box.top + shown.y) * ky, shown.w * kx, shown.h * ky)
    }, () => document.querySelectorAll('.viewer .glass, .status-bar, .connection-notice'), 500, () => {
      if (!stillSource || document.body.dataset.stage !== 'session' || shared.visibleSource() !== stillSource) return
      const box = stillSource.getBoundingClientRect()
      return [revision, innerWidth, innerHeight, box.left, box.top, box.width, box.height].join('/')
    })
    if (!document.fullscreenEnabled) shared.fullscreenButton.classList.add('hidden')
    shared.fullscreenButton.onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
      else document.documentElement.requestFullscreen().catch(() => shared.status('The browser blocked full screen. Press F11 instead'))
    }
    document.addEventListener('fullscreenchange', () => { shared.fullscreenButton.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen' })
  }

  return {visibleSource, bindExpertViewer}
}
