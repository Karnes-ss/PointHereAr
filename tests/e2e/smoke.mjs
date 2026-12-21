import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
const context = await browser.newContext({permissions: ['camera', 'microphone']})
const helper = await signInContext(context, baseUrl)
const phone = await context.newPage()
const guest = await browser.newContext({permissions: ['camera', 'microphone']})
const expert = await guest.newPage()
for (const browserContext of [context, guest]) await browserContext.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({status: 200, contentType: 'text/javascript', body: 'window.XR8 = {}'}))

async function waitForVisibleMarker(page, elementId) {
  await page.waitForFunction(id => {
    const source = document.getElementById(id)
    if (!source || source.classList.contains('hidden')) return false
    if (source.tagName === 'VIDEO' && source.videoWidth === 0) return false
    if (source.tagName === 'IMG' && !source.complete) return false
    const canvas = document.createElement('canvas')
    canvas.width = 320; canvas.height = 480
    const ctx = canvas.getContext('2d', {willReadFrequently: true})
    ctx.drawImage(source, 0, 0, 320, 480)
    const pixels = ctx.getImageData(0, 0, 320, 150).data
    let mark = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 110 && pixels[i + 1] < 150 && pixels[i + 2] > 200) mark++
    }
    return mark > 30
  }, elementId, {timeout: 10000})
}

async function waitForFrozenFrame(page) {
  await page.locator('#freeze-stage:not(.hidden)').waitFor({timeout: 5000})
  await page.getByText('Frozen · Tap where you want to point').waitFor({timeout: 5000})
}

try {
  await phone.goto(`${baseUrl}/phone.html?simulate=1`)
  await phone.getByRole('button', {name: 'Desktop simulation'}).click()
  const code = (await phone.locator('#room-code').textContent()).trim()
  await phone.locator('#copy-link:not(.hidden):not([disabled])').waitFor({timeout: 5000})
  await openViewer(expert, `${baseUrl}/expert.html?room=${code}`)
  await phone.getByRole('button', {name: 'Allow sharing'}).click()
  await expert.getByText('You’re connected. Click “Freeze” to point at something').waitFor({timeout: 15000})
  assert.equal(await expert.locator('#freeze-btn + #live-btn').count(), 1)
  await expert.waitForFunction(() => document.querySelector('#remote-audio').srcObject?.getAudioTracks().length === 1, {timeout: 10000})
  await phone.waitForFunction(() => document.querySelector('#remote-audio').srcObject?.getAudioTracks().length === 1, {timeout: 10000})
  await expert.getByRole('button', {name: 'Freeze'}).click()
  await waitForFrozenFrame(expert)
  await expert.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await expert.getByText(/\(1 total\)/).waitFor({timeout: 5000})
  await waitForVisibleMarker(expert, 'live-video')

  await expert.getByRole('button', {name: 'Freeze'}).click()
  await waitForFrozenFrame(expert)
  const overlay = expert.locator('#annotation-overlay')
  const arrows = JSON.parse(await overlay.getAttribute('data-arrows'))
  if (arrows.length !== 1) throw new Error('Existing arrow handle was not shown')
  const arrowBox = await overlay.boundingBox()
  const fromX = arrowBox.x + arrows[0].x * arrowBox.width
  const fromY = arrowBox.y + arrows[0].y * arrowBox.height
  await expert.mouse.move(fromX, fromY)
  await expert.mouse.down()
  await expert.mouse.move(fromX + 65, fromY + 40, {steps: 6})
  await expert.mouse.up()
  await expert.getByText('Arrow moved. Ask them to move their phone to check it stays in place.').waitFor({timeout: 5000})

  await expert.getByRole('button', {name: 'Freeze'}).click()
  await waitForFrozenFrame(expert)
  await expert.getByRole('button', {name: 'Draw', exact: true}).click()
  const brushBox = await overlay.boundingBox()
  const beforeStroke = await expert.locator('#freeze-image').getAttribute('src')
  await expert.mouse.move(brushBox.x + 100, brushBox.y + 180)
  await expert.mouse.down()
  await expert.mouse.move(brushBox.x + 170, brushBox.y + 210, {steps: 12})
  await expert.mouse.up()
  await expert.waitForFunction(previous => document.querySelector('#freeze-image').getAttribute('src') !== previous, beforeStroke, {timeout: 5000})
  await expert.mouse.move(brushBox.x + 120, brushBox.y + 250)
  const secondStrokeFrame = await expert.locator('#freeze-image').getAttribute('src')
  await expert.mouse.down()
  await expert.mouse.move(brushBox.x + 220, brushBox.y + 275, {steps: 12})
  await expert.mouse.up()
  await expert.waitForFunction(previous => document.querySelector('#freeze-image').getAttribute('src') !== previous, secondStrokeFrame, {timeout: 5000})
  // A hidden player can pause while its peer stays connected. Check for new frames on resume.
  await expert.evaluate(() => {
    const video = document.querySelector('#live-video')
    window.beforeResume = video.srcObject
    video.pause()
  })
  await expert.getByRole('button', {name: 'Back to live'}).click()
  await expert.waitForFunction(() => !document.querySelector('#live-video').paused, null, {timeout: 2000})
  assert.ok(await expert.evaluate(async () => {
    const video = document.querySelector('#live-video')
    const paint = () => new Promise(resolve => video.requestVideoFrameCallback((_, metadata) => resolve(metadata.mediaTime)))
    return Promise.race([
      (async () => {
        const first = await paint()
        return (await paint()) > first && video.srcObject === window.beforeResume &&
          !video.classList.contains('hidden') && document.querySelector('#freeze-stage').classList.contains('hidden')
      })(),
      new Promise(resolve => setTimeout(() => resolve(false), 3000)),
    ])
  }), 'video must present new frames on the existing stream after drawing')
  await expert.getByRole('button', {name: 'Undo'}).click()
  await expert.getByText(/Undone \(2 left\)/).waitFor({timeout: 5000})
  await expert.getByRole('button', {name: 'Undo'}).click()
  await expert.getByText(/Undone \(1 left\)/).waitFor({timeout: 5000})

  await expert.getByRole('button', {name: 'Arrow', exact: true}).click()
  await expert.getByRole('button', {name: 'Freeze'}).click()
  await waitForFrozenFrame(expert)
  const box = await phone.locator('#camera').boundingBox()
  await phone.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await phone.mouse.down()
  await phone.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, {steps: 5})
  await phone.mouse.up()
  await overlay.click({position: {x: 150, y: 150}})
  await expert.getByText(/Their phone moved/).waitFor({timeout: 5000})
  await phone.getByRole('button', {name: 'Clear all', exact: true}).click()
  await phone.getByText('Annotations cleared').waitFor({timeout: 5000})
  console.log('PASS: Two-way audio, WebRTC video, arrow drag, spatial strokes, undo, motion rejection and clear')

  console.log('Opening the second camera page for relay testing')
  const relayPhone = await guest.newPage()
  await relayPhone.addInitScript(() => {
    window.previewCount = 0
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type === 'image/jpeg' && quality === 0.48) window.previewCount++
      return encode.call(this, done, type, quality)
    }
  })
  console.log('Opening the second viewer page for relay testing')
  const relayExpert = await context.newPage()
  console.log('Opening the home page for relay testing')
  await relayExpert.goto(baseUrl)
  await relayExpert.locator('#home-hero a.primary').filter({hasText: /^Create room$/}).click()
  await relayExpert.getByRole('link', {name: 'Watch & annotate', exact: true}).click()
  await relayExpert.locator('#invite-info:not(.hidden)').waitFor({timeout: 5000})
  const relayCode = (await relayExpert.locator('#invite-code').textContent()).trim()
  await relayPhone.goto(`${baseUrl}/phone.html?room=${relayCode}&relay=1&simulate=1`)
  await relayPhone.getByRole('button', {name: 'Desktop simulation'}).click()
  await relayPhone.waitForFunction(code => document.querySelector('#room-code')?.textContent === code, relayCode, {timeout: 5000})
  await relayPhone.waitForFunction(() => {
    const button = document.querySelector('#copy-link')
    return button?.classList.contains('hidden') && button.disabled
  }, undefined, {timeout: 5000})
  await relayPhone.getByText(`${helper.username} wants to see your camera. Allow?`).waitFor({timeout: 5000})
  await relayPhone.getByRole('button', {name: 'Allow sharing'}).click()
  await relayExpert.getByText('Slow connection, video may be choppy').waitFor({timeout: 10000})
  await relayPhone.waitForFunction(() => window.previewCount > 0)
  await relayExpert.getByRole('button', {name: 'Freeze'}).click()
  await waitForFrozenFrame(relayExpert)
  const previews = await relayPhone.evaluate(() => window.previewCount)
  await relayPhone.waitForTimeout(1100)
  assert.equal(await relayPhone.evaluate(() => window.previewCount), previews, 'no preview encoding while the only viewer is frozen')
  await relayExpert.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await relayExpert.getByText(/\(1 total\)/).waitFor({timeout: 5000})
  await waitForVisibleMarker(relayExpert, 'relay-frame')
  assert.ok(await relayPhone.evaluate(() => window.previewCount) > previews)
  console.log('PASS: Viewer invitations, WebSocket video relay, freeze and annotation')
} finally {
  await browser.close()
}
