import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {launchBrowser} from '../helpers/browser.mjs'
import {registerCookie} from '../helpers/account.mjs'
import {roomSocket} from '../helpers/socket.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const {cookie} = await registerCookie(baseUrl)
const phone = roomSocket(baseUrl.replace(/^http/, 'ws'), 'role=phone', cookie)
const joined = await phone.take('joined')
const browser = await launchBrowser({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})
const context = await browser.newContext({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, permissions: ['microphone']})
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
const annotations = []
const arrows = [{id: 'existing-arrow', x: 0.7, y: 0.4}]
let image, frozenRequests = 0
phone.ws.on('message', data => {
  const msg = JSON.parse(data.toString())
  if (msg.type === 'freeze-request') {
    frozenRequests++
    phone.send({type: 'frozen-frame', to: msg.from, id: msg.id, kind: 'spatial', image, width: 400, height: 600, arrows, trackingReady: true})
  }
  if (msg.type === 'media-ready') phone.send({type: 'fallback-frame', image})
  if (['annotate', 'draw-stroke'].includes(msg.type)) annotations.push(msg)
})

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const touchPoint = (x, y, id = 1) => ({x, y, id, radiusX: 1, radiusY: 1, force: 1})
async function touch(type, points = []) { await cdp.send('Input.dispatchTouchEvent', {type, touchPoints: points}) }
async function position(x, y) {
  const box = await page.locator('#annotation-overlay').boundingBox()
  assert.ok(box && box.width > 0 && box.height > 0)
  return touchPoint(box.x + box.width * x, box.y + box.height * y)
}
async function tap(x, y, {dx = 0, delay = 0} = {}) {
  const point = await position(x, y)
  await touch('touchStart', [point])
  if (dx) await touch('touchMove', [{...point, x: point.x + dx}])
  if (delay) await sleep(delay)
  await touch('touchEnd')
}
async function drag(from, to) {
  const first = await position(...from), last = await position(...to)
  await touch('touchStart', [first])
  for (let step = 1; step <= 5; step++) await touch('touchMove', [{...first, x: first.x + (last.x - first.x) * step / 5, y: first.y + (last.y - first.y) * step / 5}])
  await touch('touchEnd')
}
async function view() {
  return page.locator('#freeze-stage').evaluate(stage => {
    const matrix = new DOMMatrix(getComputedStyle(stage).transform)
    return {scale: matrix.a, x: matrix.e, y: matrix.f}
  })
}
async function pinch(factor, distance = 80, translation = {x: 0, y: 0}) {
  const center = await page.evaluate(() => ({x: innerWidth / 2, y: innerHeight / 2}))
  const first = touchPoint(center.x - distance / 2, center.y, 1)
  const second = touchPoint(center.x + distance / 2, center.y, 2)
  await touch('touchStart', [first, second])
  for (let step = 1; step <= 5; step++) {
    const ratio = 1 + (factor - 1) * step / 5
    const dx = translation.x * step / 5, dy = translation.y * step / 5
    await touch('touchMove', [touchPoint(center.x + dx - distance * ratio / 2, center.y + dy, 1), touchPoint(center.x + dx + distance * ratio / 2, center.y + dy, 2)])
  }
  await touch('touchEnd')
}
async function freeze() {
  const before = frozenRequests
  await page.locator('#freeze-btn').click()
  const deadline = Date.now() + 5000
  while (frozenRequests === before) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for a freeze request at the phone')
    await sleep(10)
  }
  await page.locator('#freeze-stage:not(.hidden)').waitFor()
  await page.waitForFunction(() => {
    const overlay = document.querySelector('#annotation-overlay')
    return !document.querySelector('#freeze-btn').disabled && overlay.width > 0 && overlay.dataset.arrows?.includes('existing-arrow') && document.querySelector('#freeze-sync').classList.contains('hidden')
  })
}
async function reset() {
  if (Math.abs((await view()).scale - 1) > 0.001) await page.locator('#reset-zoom').click()
  assert.ok(Math.abs((await view()).scale - 1) < 0.001)
}
function near(actual, expected, label, tolerance = 0.004) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected}, got ${actual}`)
}
async function noAnnotation(action, label) {
  const before = annotations.length
  await action()
  await sleep(120)
  assert.equal(annotations.length, before, label)
}
async function draw(points) {
  const first = await position(...points[0])
  await touch('touchStart', [first])
  for (const point of points.slice(1)) await touch('touchMove', [await position(...point)])
  await touch('touchEnd')
  return phone.take('draw-stroke')
}

try {
  await openViewer(page, `${baseUrl}/expert.html?room=${joined.room}`)
  image = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 400; canvas.height = 600
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ccd5db'; ctx.fillRect(0, 0, 400, 600)
    ctx.fillStyle = '#58727f'
    for (let y = 0; y < 600; y += 40) for (let x = 0; x < 400; x += 40) ctx.fillRect(x + 8, y + 8, 20, 20)
    return canvas.toDataURL('image/jpeg')
  })
  const request = await phone.take('join-request')
  phone.send({type: 'approve', participantId: request.participantId})
  await phone.take('approved')
  await page.waitForFunction(() => document.body.dataset.stage === 'session' && !document.querySelector('#freeze-btn').disabled)
  await page.waitForFunction(() => document.querySelector('#relay-frame').naturalWidth > 0 && document.querySelector('#empty-state').classList.contains('hidden'))
  await freeze()

  await tap(0.35, 0.6)
  const plainArrow = await phone.take('annotate')
  near(plainArrow.x, 0.35, 'Unscaled arrow x'); near(plainArrow.y, 0.6, 'Unscaled arrow y')
  await noAnnotation(() => pinch(2), 'Pinching must not place an arrow')
  near((await view()).scale, 2, 'Two-finger pinch scale', 0.03)
  await tap(0.35, 0.6)
  const enlargedArrow = await phone.take('annotate')
  near(enlargedArrow.x, plainArrow.x, 'Arrow x remains in original image')
  near(enlargedArrow.y, plainArrow.y, 'Arrow y remains in original image')

  await noAnnotation(() => pinch(1, 80, {x: 22, y: 16}), 'Two-finger movement must pan without annotating')
  await tap(0.35, 0.6)
  const pannedArrow = await phone.take('annotate')
  near(pannedArrow.x, plainArrow.x, 'Panned arrow x remains in original image')
  near(pannedArrow.y, plainArrow.y, 'Panned arrow y remains in original image')
  console.log('PASS: Pinch and pan avoid unintended marks and preserve arrow coordinates')

  await reset()
  await page.getByRole('button', {name: 'Draw', exact: true}).click()
  const path = [[0.4, 0.5], [0.43, 0.52], [0.46, 0.54], [0.49, 0.56], [0.52, 0.58]]
  const plainStroke = await draw(path)
  await noAnnotation(() => pinch(2), 'A pinch in pen mode must not send a stroke')
  const enlargedStroke = await draw(path)
  assert.equal(enlargedStroke.points.length, plainStroke.points.length)
  for (let index = 0; index < plainStroke.points.length; index++) {
    near(enlargedStroke.points[index][0], plainStroke.points[index][0], `Stroke point ${index} x`)
    near(enlargedStroke.points[index][1], plainStroke.points[index][1], `Stroke point ${index} y`)
  }
  await noAnnotation(async () => {
    const first = await position(0.4, 0.5), next = await position(0.44, 0.52)
    await touch('touchStart', [first])
    await touch('touchMove', [next])
    await touch('touchStart', [next, touchPoint(next.x + 65, next.y + 15, 2)])
    await touch('touchMove', [touchPoint(next.x - 15, next.y - 10, 1), touchPoint(next.x + 85, next.y + 20, 2)])
    // Lifting one finger must not turn the remaining finger into a new stroke.
    await touch('touchEnd', [touchPoint(next.x - 15, next.y - 10, 1)])
    await touch('touchMove', [touchPoint(next.x + 5, next.y + 5, 1)])
    await touch('touchEnd')
  }, 'The second finger must cancel an unfinished stroke without sending it')
  console.log('PASS: Zoomed drawing preserves stroke coordinates. A second touch cancels the stroke before sending')

  await reset()
  await page.getByRole('button', {name: 'Arrow', exact: true}).click()
  const initialView = await view()
  await noAnnotation(() => drag([0.35, 0.55], [0.45, 0.6]), 'Unscaled blank dragging must do nothing')
  assert.deepEqual(await view(), initialView)
  await noAnnotation(() => tap(0.35, 0.6, {delay: 340}), 'Long pressing blank space must not place an arrow')
  await noAnnotation(() => tap(0.35, 0.6, {dx: 10}), 'Moving beyond eight pixels must not count as a short tap')
  await tap(0.35, 0.6, {dx: 5})
  const shortTap = await phone.take('annotate')
  assert.equal(shortTap.markerId, undefined)
  await pinch(2)
  const beforePan = await view()
  await noAnnotation(() => drag([0.35, 0.55], [0.4, 0.58]), 'Enlarged blank dragging must pan without adding an arrow')
  const afterPan = await view()
  assert.ok(Math.hypot(afterPan.x - beforePan.x, afterPan.y - beforePan.y) > 10)
  await reset()
  await pinch(2)
  await drag([0.7, 0.4], [0.65, 0.45])
  const moved = await phone.take('annotate')
  assert.equal(moved.markerId, 'existing-arrow')
  near(moved.x, 0.65, 'Existing arrow drag x'); near(moved.y, 0.45, 'Existing arrow drag y')
  console.log('PASS: Arrow tap threshold, existing arrow drag and zoom-only panning on empty space')

  await reset()
  await noAnnotation(() => pinch(10, 20), 'Zooming to the maximum must not annotate')
  near((await view()).scale, 4, 'Zoom is capped at four', 0.001)
  await noAnnotation(() => pinch(0.05, 200), 'Zooming out must not annotate')
  near((await view()).scale, 1, 'Zoom cannot go below one', 0.001)
  await pinch(2)
  await page.locator('#reset-zoom').click()
  near((await view()).scale, 1, 'Restore button resets zoom', 0.001)
  await pinch(2)
  await freeze()
  near((await view()).scale, 1, 'A new freeze resets zoom', 0.001)
  await pinch(2)
  await page.locator('#live-btn').click()
  near((await view()).scale, 1, 'Returning to live resets zoom', 0.001)
  await freeze()

  const wheelView = await view()
  const mouseFrom = await position(0.35, 0.6), mouseTo = await position(0.43, 0.65)
  await page.mouse.move(mouseFrom.x, mouseFrom.y)
  await page.mouse.wheel(0, -400)
  assert.deepEqual(await view(), wheelView, 'Mouse wheel must not zoom')
  await page.mouse.down()
  await page.mouse.move(mouseTo.x, mouseTo.y, {steps: 5})
  await page.mouse.up()
  const mouseArrow = await phone.take('annotate')
  near(mouseArrow.x, 0.43, 'Mouse retains original drag-to-place behavior x')
  near(mouseArrow.y, 0.65, 'Mouse retains original drag-to-place behavior y')
  assert.deepEqual(await view(), wheelView, 'Mouse dragging must not transform the frozen image')

  await pinch(4, 60)
  for (let step = 0; step < 6; step++) await noAnnotation(() => pinch(1, 40, {x: 100, y: 150}), 'Panning to the image edge must not annotate')
  await page.setViewportSize({width: 844, height: 390})
  await page.waitForTimeout(80)
  const rotated = await page.locator('#freeze-stage').evaluate(stage => {
    const matrix = new DOMMatrix(getComputedStyle(stage).transform)
    const rect = stage.getBoundingClientRect()
    return {x: matrix.e, y: matrix.f, maxX: stage.offsetWidth * (matrix.a - 1) / 2, maxY: stage.offsetHeight * (matrix.a - 1) / 2,
      visible: rect.left < innerWidth && rect.right > 0 && rect.top < innerHeight && rect.bottom > 0}
  })
  assert.equal(rotated.visible, true, 'The panned image must remain visible after rotating the screen')
  assert.ok(Math.abs(rotated.x) <= rotated.maxX + 1 && Math.abs(rotated.y) <= rotated.maxY + 1, 'Rotation must constrain pan to the new image dimensions')
  await reset()

  for (const viewport of [{width: 320, height: 844}, {width: 390, height: 844}, {width: 844, height: 390}, {width: 1440, height: 900}]) {
    await page.setViewportSize(viewport)
    await page.waitForTimeout(50)
    const freeze = await page.locator('#freeze-btn').boundingBox()
    const live = await page.locator('#freeze-btn + #live-btn').boundingBox()
    assert.ok(Math.abs(live.y - freeze.y) < 1 && live.x >= freeze.x + freeze.width - 1 &&
      live.x - freeze.x - freeze.width < 10, 'Back to live must sit just to the right of Freeze')
    if (viewport.width === 1440) assert.equal(await page.locator('.dock .sep:visible').count(), 1)
    if (viewport.width === 320) {
      await pinch(2)
      assert.equal(await page.locator('#reset-zoom').isEnabled(), true)
      for (const selector of ['#reset-zoom', '#fullscreen-btn', '#leave-room', '#end-room']) {
        const button = page.locator(selector)
        if (!await button.isVisible()) continue
        assert.equal(await button.evaluate(element => {
          const rect = element.getBoundingClientRect()
          const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          return !!target && element.contains(target)
        }), true, `${selector} must be reachable at 320px and not covered by the status bar`)
      }
    }
    for (const selector of ['.dock', '.status-bar']) {
      const rect = await page.locator(selector).boundingBox()
      assert.ok(rect.x >= -1 && rect.x + rect.width <= viewport.width + 1, `${selector} must fit a narrow screen`)
      assert.ok(!(rect.x <= viewport.width / 2 && rect.x + rect.width >= viewport.width / 2 && rect.y <= viewport.height / 2 && rect.y + rect.height >= viewport.height / 2), `${selector} must not cover the picture center`)
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Narrow screens must not overflow horizontally')
    await mkdir(new URL('../../test-results/', import.meta.url), {recursive: true})
    await page.screenshot({path: fileURLToPath(new URL(`../../test-results/touch-zoom-${viewport.width}x${viewport.height}.png`, import.meta.url))})
    if (viewport.width === 320) await reset()
  }
  console.log('PASS: 1–4x zoom, reset on freeze and resume, mouse controls and unobstructed narrow-screen layout')
} finally {
  await touch('touchCancel').catch(() => {})
  await browser.close()
  await phone.close()
}
