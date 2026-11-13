import {MSG} from '../protocol.js'

export function createExpertOverlay(shared) {
  shared.tool = 'arrow'
  shared.frozenArrows = []
  shared.gesture = null
  shared.queuedGesture = null
  shared.overlay = shared.$('annotation-overlay')
  shared.overlayContext = shared.overlay.getContext('2d')

  function syncOverlay() {
    if (!shared.frozen) return
    const image = shared.$('freeze-image')
    const width = image.clientWidth, height = image.clientHeight
    if (!width || !height) return
    shared.overlay.width = width; shared.overlay.height = height
    shared.setView(shared.view.scale, shared.view.x, shared.view.y)
    if (shared.touches.size >= 2) shared.startPinch()
    shared.overlay.dataset.arrows = JSON.stringify(shared.frozenArrows)
    shared.drawOverlay()
  }

  function drawOverlay() {
    const width = shared.overlay.width, height = shared.overlay.height
    shared.overlayContext.clearRect(0, 0, width, height)
    if (!shared.frozen) return
    for (const arrow of shared.frozenArrows) {
      const x = arrow.x * width, y = arrow.y * height
      shared.overlayContext.beginPath()
      shared.overlayContext.arc(x, y, 26, 0, Math.PI * 2)
      shared.overlayContext.strokeStyle = shared.markColor
      shared.overlayContext.lineWidth = 3
      shared.overlayContext.stroke()
    }
    const visibleGesture = shared.gesture || shared.queuedGesture
    if (visibleGesture?.type === 'arrow') {
      const x = visibleGesture.x * width, y = visibleGesture.y * height
      shared.overlayContext.fillStyle = shared.markColor
      shared.overlayContext.beginPath()
      shared.overlayContext.arc(x, y, 8, 0, Math.PI * 2)
      shared.overlayContext.fill()
      shared.overlayContext.beginPath()
      shared.overlayContext.moveTo(x, y - 8)
      shared.overlayContext.lineTo(x - 14, y - 48)
      shared.overlayContext.lineTo(x + 14, y - 48)
      shared.overlayContext.closePath()
      shared.overlayContext.fill()
    } else if (visibleGesture?.type === 'draw') {
      shared.overlayContext.strokeStyle = shared.markColor
      shared.overlayContext.lineWidth = 5
      shared.overlayContext.lineCap = 'round'
      shared.overlayContext.lineJoin = 'round'
      shared.overlayContext.beginPath()
      visibleGesture.points.forEach(([x, y], index) => index ? shared.overlayContext.lineTo(x * width, y * height) : shared.overlayContext.moveTo(x * width, y * height))
      shared.overlayContext.stroke()
    }
  }

  function pointOnOverlay(event) {
    // The transformed bounding box includes the translation and scale, so these ratios
    // invert the view transform back into the original image's 0–1 space.
    const rect = shared.overlay.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    }
  }

  function setTool(next) {
    shared.tool = next
    shared.$('arrow-tool').classList.toggle('selected', next === 'arrow')
    shared.$('draw-tool').classList.toggle('selected', next === 'draw')
    shared.$('arrow-tool').setAttribute('aria-pressed', String(next === 'arrow'))
    shared.$('draw-tool').setAttribute('aria-pressed', String(next === 'draw'))
    if (shared.frozen) shared.status(next === 'arrow' ? 'Tap to place an arrow or drag one to move it' : 'Drag to draw')
  }

  function submitGesture(completed, id) {
    if (!id) return
    if (completed.type === 'arrow') {
      shared.send({type: MSG.ANNOTATE, id, markerId: completed.markerId, x: completed.x, y: completed.y})
      shared.status(completed.markerId ? 'Moving the arrow…' : 'Placing the arrow…')
    } else {
      // Sample evenly, including both endpoints within the protocol's point limit.
      const points = completed.points.length <= 120 ? completed.points :
        Array.from({length: 120}, (_, index) => completed.points[Math.round(index * (completed.points.length - 1) / 119)])
      shared.send({type: MSG.DRAW_STROKE, id, points})
      shared.status('Placing the line…')
    }
  }

  function completeGesture(completed, point) {
    if (completed.type === 'arrow') {
      Object.assign(completed, point)
    } else {
      const last = completed.points.at(-1)
      if (Math.hypot((point.x - last[0]) * shared.overlay.width, (point.y - last[1]) * shared.overlay.height) >= 2) completed.points.push([point.x, point.y])
      if (completed.points.length < 2) { shared.status('Drag to draw a line'); shared.drawOverlay(); return }
    }
    if (!shared.frozenId) {
      shared.queuedGesture = completed
      shared.status('Got it. The annotation is placed when the sharper image is ready')
    } else shared.submitGesture(completed, shared.frozenId)
    shared.drawOverlay()
  }

  function bindExpertOverlay() {
    shared.overlay.onpointerdown = event => {
      if (event.pointerType === 'touch') return
      if (!shared.frozen) return
      if (shared.queuedGesture) return shared.status('Still placing the last annotation. Please wait')
      if (!shared.frozenId && !shared.freezeWanted) return shared.status('The frozen image isn’t ready. Click “Freeze” again')
      event.preventDefault()
      shared.overlay.setPointerCapture(event.pointerId)
      const point = shared.pointOnOverlay(event)
      if (shared.tool === 'draw') shared.gesture = {type: 'draw', points: [[point.x, point.y]]}
      else {
        const existing = shared.frozenArrows.find(arrow => Math.hypot((arrow.x - point.x) * shared.overlay.width, (arrow.y - point.y) * shared.overlay.height) < 32)
        shared.gesture = {type: 'arrow', markerId: existing?.id, x: point.x, y: point.y}
      }
      shared.drawOverlay()
    }
    shared.overlay.onpointermove = event => {
      if (event.pointerType === 'touch') return
      if (!shared.gesture) return
      const point = shared.pointOnOverlay(event)
      if (shared.gesture.type === 'arrow') Object.assign(shared.gesture, point)
      else {
        const last = shared.gesture.points.at(-1)
        if (Math.hypot((point.x - last[0]) * shared.overlay.width, (point.y - last[1]) * shared.overlay.height) >= 5) shared.gesture.points.push([point.x, point.y])
      }
      shared.drawOverlay()
    }
    shared.overlay.onpointerup = event => {
      if (event.pointerType === 'touch') return
      if (!shared.gesture) return
      const point = shared.pointOnOverlay(event)
      const completed = shared.gesture
      shared.gesture = null
      shared.completeGesture(completed, point)
    }
    shared.overlay.onpointercancel = event => { if (event.pointerType !== 'touch') { shared.gesture = null; shared.drawOverlay() } }
    shared.$('freeze-image').onload = shared.syncOverlay
    new ResizeObserver(shared.syncOverlay).observe(shared.$('freeze-image'))
    shared.$('arrow-tool').onclick = () => shared.setTool('arrow')
    shared.$('draw-tool').onclick = () => shared.setTool('draw')
    shared.$('undo-expert').onclick = () => { shared.send({type: MSG.UNDO}); shared.showLive(); shared.status('Undoing…') }
    shared.$('freeze-btn').onclick = () => {
      if (!shared.peerOnline || (shared.annotationLock?.holder && shared.annotationLock.holder !== shared.participantId)) return
      shared.showLive(false)
      const previewReady = shared.showInstantPreview()
      shared.requestFrozenFrame()
      shared.status(previewReady ? 'Frozen. Loading a sharper image…' : 'Getting the view…')
    }
    shared.$('live-btn').onclick = () => { shared.showLive(); shared.status('Back to live') }
    shared.$('clear-expert').onclick = () => { shared.send({type: MSG.CLEAR}); shared.showLive(); shared.status('Clearing all annotations…') }
  }

  function receiveAnnotationResult(msg) {
    if (msg.id && msg.id !== shared.frozenId) return
    shared.queuedGesture = null
    shared.drawOverlay()
    if (msg.ok && msg.kind === 'undo') shared.status(`Undone (${msg.count} left)`)
    else if (msg.ok && msg.kind === 'stroke') shared.status(`Line placed. ${msg.anchored === false ? 'This area has little texture, so it may drift as the phone moves.' : 'Keep drawing if you like.'}`)
    else if (msg.ok && msg.action === 'moved') shared.status(msg.anchored === false ? 'Arrow moved. This area has little texture, so it may drift as the phone moves.' : 'Arrow moved. Ask them to move their phone to check it stays in place.')
    else shared.status(msg.ok ? `Arrow placed (${msg.count} total). ${msg.anchored === false ? 'This area has little texture, so it may drift as the phone moves.' : 'Ask them to move their phone to check it stays in place.'}` : msg.reason)
    if (msg.ok && msg.kind === 'stroke' && shared.frozen) shared.requestFrozenFrame()
    else if (msg.ok) shared.showLive()
  }

  return {receiveAnnotationResult, syncOverlay, drawOverlay, pointOnOverlay, setTool, submitGesture, completeGesture, bindExpertOverlay}
}
