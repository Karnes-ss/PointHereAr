export function createExpertZoom(shared) {
  shared.freezeStage = shared.$('freeze-stage')
  shared.view = {scale: 1, x: 0, y: 0}
  shared.touches = new Map()
  shared.touchAction = null
  shared.pinch = null
  shared.touchNavigation = false

  function setView(scale, x, y) {
    shared.view.scale = Math.min(4, Math.max(1, scale))
    const maxX = shared.freezeStage.offsetWidth * (shared.view.scale - 1) / 2
    const maxY = shared.freezeStage.offsetHeight * (shared.view.scale - 1) / 2
    shared.view.x = Math.max(-maxX, Math.min(maxX, x))
    shared.view.y = Math.max(-maxY, Math.min(maxY, y))
    shared.freezeStage.style.transform = `translate(${shared.view.x}px, ${shared.view.y}px) scale(${shared.view.scale})`
    shared.$('reset-zoom').classList.toggle('hidden', !shared.frozen)
    shared.$('reset-zoom').disabled = shared.view.scale === 1 && shared.view.x === 0 && shared.view.y === 0
  }

  function resetZoom() {
    const ids = [...shared.touches.keys()]
    shared.touches.clear(); shared.touchAction = null; shared.pinch = null; shared.touchNavigation = false; shared.gesture = null
    for (const id of ids) if (shared.freezeStage.hasPointerCapture(id)) shared.freezeStage.releasePointerCapture(id)
    shared.setView(1, 0, 0)
  }

  function startPinch() {
    const [a, b] = [...shared.touches.values()]
    if (!a || !b) return
    const mid = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}
    const rect = shared.freezeStage.getBoundingClientRect()
    const center = {x: rect.left + rect.width / 2 - shared.view.x, y: rect.top + rect.height / 2 - shared.view.y}
    shared.pinch = {distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), scale: shared.view.scale, center,
      anchor: {x: (mid.x - center.x - shared.view.x) / shared.view.scale, y: (mid.y - center.y - shared.view.y) / shared.view.scale}}
  }

  function movePinch() {
    const [a, b] = [...shared.touches.values()]
    if (!shared.pinch || !a || !b) return
    const scale = Math.max(1, Math.min(4, shared.pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / shared.pinch.distance))
    shared.setView(scale, (a.x + b.x) / 2 - shared.pinch.center.x - shared.pinch.anchor.x * scale,
      (a.y + b.y) / 2 - shared.pinch.center.y - shared.pinch.anchor.y * scale)
  }

  function finishTouch(event, canceled = false) {
    if (event.pointerType !== 'touch' || !shared.touches.has(event.pointerId)) return
    event.preventDefault()
    shared.touches.delete(event.pointerId)
    const action = shared.touchAction, completed = shared.gesture
    const moved = action ? Math.max(action.moved, Math.hypot(event.clientX - action.x, event.clientY - action.y)) : Infinity
    if (!canceled && !shared.touchNavigation && action?.pointerId === event.pointerId && completed &&
      (action.kind !== 'arrow-tap' || (moved < 8 && performance.now() - action.started < 300))) {
      shared.gesture = null
      shared.completeGesture(completed, shared.pointOnOverlay(event))
    }
    shared.gesture = null; shared.touchAction = null
    if (!shared.touches.size) { shared.touchNavigation = false; shared.pinch = null }
    else { shared.touchNavigation = true; shared.pinch = null; shared.startPinch() }
    shared.drawOverlay()
  }

  function bindExpertZoom() {
    shared.freezeStage.onpointerdown = event => {
      if (event.pointerType !== 'touch' || !shared.frozen) return
      event.preventDefault()
      shared.touches.set(event.pointerId, {x: event.clientX, y: event.clientY})
      shared.freezeStage.setPointerCapture(event.pointerId)
      if (shared.touches.size >= 2) {
        // A second finger cancels the in-progress annotation. The remaining finger
        // stays in navigation mode until every finger has lifted.
        shared.gesture = null; shared.touchAction = null; shared.touchNavigation = true
        shared.startPinch(); shared.drawOverlay()
        return
      }
      if (shared.touchNavigation) return
      if (shared.queuedGesture) return shared.status('The last mark is still being placed. Please wait')
      if (!shared.frozenId && !shared.freezeWanted) return shared.status('The paused view isn’t ready. Click “Pause” again')
      const point = shared.pointOnOverlay(event)
      const existing = shared.tool === 'arrow' && shared.frozenArrows.find(arrow => Math.hypot((arrow.x - point.x) * shared.overlay.width, (arrow.y - point.y) * shared.overlay.height) < 32)
      shared.touchAction = {pointerId: event.pointerId, x: event.clientX, y: event.clientY, started: performance.now(), moved: 0, panX: shared.view.x, panY: shared.view.y,
        kind: shared.tool === 'draw' ? 'draw' : existing ? 'arrow-drag' : 'arrow-tap'}
      shared.gesture = shared.tool === 'draw' ? {type: 'draw', points: [[point.x, point.y]]}
        : {type: 'arrow', markerId: existing?.id, x: point.x, y: point.y}
      shared.drawOverlay()
    }
    shared.freezeStage.onpointermove = event => {
      if (event.pointerType !== 'touch' || !shared.touches.has(event.pointerId)) return
      event.preventDefault()
      shared.touches.set(event.pointerId, {x: event.clientX, y: event.clientY})
      if (shared.touchNavigation) { shared.movePinch(); return }
      if (!shared.touchAction || shared.touchAction.pointerId !== event.pointerId) return
      const dx = event.clientX - shared.touchAction.x, dy = event.clientY - shared.touchAction.y
      shared.touchAction.moved = Math.max(shared.touchAction.moved, Math.hypot(dx, dy))
      if (shared.touchAction.kind === 'arrow-tap' && shared.touchAction.moved >= 8) {
        shared.gesture = null
        if (shared.view.scale > 1) shared.setView(shared.view.scale, shared.touchAction.panX + dx, shared.touchAction.panY + dy)
      } else if (shared.gesture) {
        const point = shared.pointOnOverlay(event)
        if (shared.gesture.type === 'arrow') Object.assign(shared.gesture, point)
        else {
          const last = shared.gesture.points.at(-1)
          if (Math.hypot((point.x - last[0]) * shared.overlay.width, (point.y - last[1]) * shared.overlay.height) >= 5) shared.gesture.points.push([point.x, point.y])
        }
      }
      shared.drawOverlay()
    }
    shared.freezeStage.onpointerup = event => shared.finishTouch(event)
    shared.freezeStage.onpointercancel = event => shared.finishTouch(event, true)
    shared.freezeStage.onlostpointercapture = event => shared.finishTouch(event, true)
    shared.$('reset-zoom').onclick = () => { shared.resetZoom(); shared.drawOverlay(); shared.status('View reset. Keep marking') }
  }

  return {setView, resetZoom, startPinch, movePinch, finishTouch, bindExpertZoom}
}
