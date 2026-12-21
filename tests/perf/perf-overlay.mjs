import test from 'node:test'
import assert from 'node:assert/strict'
import {clock, element, replaceGlobal} from '../helpers/white-box.mjs'
import {createExpertOverlay} from '../../src/client/expert/overlay.js'

test('a long stroke keeps every input point but builds each path segment only once', t => {
  const frames = [], sent = []
  let clears = 0, lines = 0, lastPath
  replaceGlobal(t, 'requestAnimationFrame', fn => frames.push(fn))
  replaceGlobal(t, 'ResizeObserver', class { observe() {} })
  replaceGlobal(t, 'Path2D', class {
    points = []
    moveTo(x, y) { this.points.push([x, y]) }
    lineTo(x, y) { lines++; this.points.push([x, y]) }
  })
  const ctx = {clearRect() { clears++ }, stroke(path) { lastPath = path }}
  const canvas = {getContext: () => ctx, dataset: {}, setPointerCapture() {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 2048, height: 512})}
  const image = {clientWidth: 2048, clientHeight: 512}
  const s = {frozen: true, frozenId: 'f', view: {}, setView() {}, touches: new Map(),
    $: id => id === 'annotation-overlay' ? canvas : id === 'freeze-image' ? image : element(),
    send: message => sent.push(message), status() {}}
  Object.assign(s, createExpertOverlay(s))
  s.bindExpertOverlay()
  s.syncOverlay()
  s.tool = 'draw'
  const point = i => ({clientX: i * 8, clientY: 256, preventDefault() {}})
  const render = () => frames.splice(0).forEach(fn => fn())
  canvas.onpointerdown(point(0)); render()
  for (let i = 1; i <= 240; i++) {
    canvas.onpointermove(point(i))
    if (i % 4 === 0) render()
  }
  assert.equal(clears, 62)
  assert.equal(lines, 240)
  assert.equal(lastPath.points.length, 241)
  assert.deepEqual(lastPath.points.at(-1), [1920, 256])
  canvas.onpointermove(point(240)); render()
  s.syncOverlay()
  assert.equal(clears, 62, 'duplicate input and repeated sync keep the bitmap')
  image.clientWidth = 1024
  s.syncOverlay()
  assert.deepEqual(lastPath.points.at(-1), [960, 256], 'resize rebuilds at the new scale')
  canvas.onpointerup(point(241))
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].points, Array.from({length: 120}, (_, i) => [Math.round(i * 241 / 119) / 256, 0.5]))
  render()
  assert.equal(clears, 64)
})

test('a static minute samples the image once and invalidates on pan, reload, resize and live video', async t => {
  const time = clock(t), listeners = {}, nodes = {}
  let draws = 0, reads = 0, left = 0, panelLeft = 0
  const panel = {...element(), dataset: {}, getBoundingClientRect: () => ({
    left: panelLeft, right: panelLeft + 100, top: 0, bottom: 100, width: 100, height: 100,
  })}
  const ctx = {fillRect() {}, drawImage() {}, getImageData(x, y, w, h) {
    reads++
    const data = new Uint8ClampedArray(w * h * 4)
    for (let row = 0; row < h; row++) data.fill(255, row * w * 4, (row + 0.5) * w * 4)
    return {data}
  }}
  replaceGlobal(t, 'innerWidth', 960)
  replaceGlobal(t, 'innerHeight', 480)
  replaceGlobal(t, 'document', {body: {dataset: {stage: 'session'}}, addEventListener() {},
    createElement: () => ({getContext: () => ctx}), querySelectorAll: () => [panel]})
  const {createExpertViewer} = await import('../../src/client/expert/viewer.js')
  const s = {$: id => nodes[id] ??= {...element(), addEventListener(name, fn) { listeners[id] = fn },
    getContext: () => ({drawImage() { draws++ }}), getBoundingClientRect: () => ({left, top: 0, width: 960, height: 480})}}
  Object.assign(s.$('freeze-image'), {naturalWidth: 960, naturalHeight: 480, complete: true})
  Object.assign(s, createExpertViewer(s))
  s.bindExpertViewer()
  time.advance(60000)
  assert.deepEqual([draws, reads], [1, 1])
  assert.equal(panel.dataset.tone, 'light')
  panelLeft = 720; time.advance(500)
  assert.equal(panel.dataset.tone, 'dark', 'moving panels resample the cached pixels')
  assert.deepEqual([draws, reads], [1, 1])
  left = 20; time.advance(500)
  assert.deepEqual([draws, reads], [1, 2])
  listeners['freeze-image'](); time.advance(500)
  assert.deepEqual([draws, reads], [2, 3])
  globalThis.innerHeight = 960; time.advance(500)
  assert.deepEqual([draws, reads], [3, 4])
  document.hidden = true; time.advance(60000)
  assert.deepEqual([draws, reads], [3, 4])
  document.hidden = false
  s.$('freeze-stage').classList.add('hidden')
  Object.assign(s.$('live-video'), {videoWidth: 960, videoHeight: 480})
  time.advance(60000)
  assert.deepEqual([draws, reads], [503, 124], 'live video keeps the original 120 and 500 ms intervals')
})
