import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})
const context = await browser.newContext({permissions: ['camera', 'microphone'], viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true})
await signInContext(context, baseUrl)
const fakeEngine = `
  window.XRExtras = {
    // Match the real SDK's DOM side effects; a no-op misses controls moving offscreen.
    FullWindowCanvas: {pipelineModule: () => ({onAttach({canvas}) {
      Object.assign(document.body.style, {width: '100%', height: '100%', margin: '0px', padding: '0px', display: 'block'})
      document.body.appendChild(canvas)
      Object.assign(canvas.style, {width: '100%', height: '100%', display: 'block'})
    }})},
    Loading: {pipelineModule: () => ({})},
    RuntimeError: {pipelineModule: () => ({})},
    PauseOnHidden: {pipelineModule: () => ({})},
  }
  let pipeline, modules
  window.XR8 = {
    GlTextureRenderer: {pipelineModule: () => ({})},
    Threejs: {
      pipelineModule: () => ({}),
      xrScene: () => ({camera: new window.THREE.PerspectiveCamera(60, 4 / 3, .01, 100), scene: new window.THREE.Scene()}),
    },
    XrController: {configure() {}, pipelineModule: () => ({}), updateCameraProjectionMatrix() {}},
    addCameraPipelineModules(items) { modules = items; pipeline = modules.find(item => item.name === 'remote-guidance') },
    run({canvas}) {
      modules.forEach(module => module.onAttach?.({canvas}))
      canvas.width = 640; canvas.height = 480
      pipeline.onStart()
      const ctx = canvas.getContext('2d')
      setInterval(() => {
        ctx.fillStyle = '#336677'
        ctx.fillRect(0, 0, 640, 480)
        pipeline.onRender()
      }, 50)
    },
  }
`

const guest = await browser.newContext({permissions: ['camera', 'microphone']})
async function cameraPage(url) {
  const page = await (new URL(url).searchParams.has('room') ? guest : context).newPage()
  await page.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({
    status: 200,
    contentType: 'text/javascript',
    body: route.request().url().includes('xr.js') ? fakeEngine : '',
  }))
  await page.goto(url)
  return page
}

async function connected(expert, phone) {
  await expert.waitForFunction(() => document.querySelector('#live-video').videoWidth > 0, {timeout: 15000})
  await expert.waitForFunction(() => document.querySelector('#remote-audio').srcObject?.getAudioTracks().length === 1, {timeout: 10000})
  await phone.waitForFunction(() => document.querySelector('#remote-audio').srcObject?.getAudioTracks().length === 1, {timeout: 10000})
}

try {
  const expert = await context.newPage()
  await expert.goto(`${baseUrl}/expert.html`)
  await expert.getByRole('button', {name: 'Create room'}).click()
  await expert.getByText('Microphone on').waitFor()
  await expert.locator('#invite-info:not(.hidden)').waitFor()
  const code = (await expert.locator('#invite-code').textContent()).trim()
  const phone = await cameraPage(`${baseUrl}/phone.html?room=${code}`)
  await phone.locator('#room-code').getByText(code).waitFor()
  assert.equal(await phone.locator('#startup').isHidden(), true)
  assert.equal(await phone.locator('#start-sim').isHidden(), true)
  await phone.getByRole('button', {name: 'Allow & open camera'}).click()
  await phone.getByText('Microphone on').waitFor()
  await connected(expert, phone)
  console.log('PASS: Phone consent in a viewer-created room starts AR, audio and video')

  // The invited page reloads, as phones often do after time in the background. It rejoins without
  // asking again, but the camera only starts on a tap, so the page must offer that tap.
  await phone.reload()
  await phone.getByText('They’re still in the room. Tap “Open camera” to keep sharing', {exact: true}).waitFor()
  await phone.getByRole('button', {name: 'Open camera', exact: true}).click()
  await connected(expert, phone)
  console.log('PASS: Reloaded phones offer one-tap camera recovery and restore video')

  const phoneFirst = await cameraPage(`${baseUrl}/phone.html`)
  await phoneFirst.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  assert.equal(await phoneFirst.getByRole('button', {name: 'End room', exact: true}).isEnabled(), true, 'A created room can be ended before opening the camera')
  assert.equal(await phoneFirst.locator('#phone-mode-label').textContent(), 'Camera off')
  await phoneFirst.getByRole('button', {name: 'Open camera'}).click()
  await phoneFirst.getByText('Microphone on').waitFor()
  await phoneFirst.locator('#phone-mode-label').getByText('Camera preview', {exact: true}).waitFor()
  await phoneFirst.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const secondCode = (await phoneFirst.locator('#room-code').textContent()).trim()
  await phoneFirst.getByRole('button', {name: 'Hide controls', exact: true}).click()
  assert.equal(await phoneFirst.locator('#phone-controls-content').isHidden(), true)
  const invitedExpert = await guest.newPage()
  await openViewer(invitedExpert, `${baseUrl}/expert.html?room=${secondCode}`)
  await phoneFirst.getByRole('button', {name: 'Hide controls', exact: true}).waitFor()
  assert.equal(await phoneFirst.locator('#phone-controls-toggle').getAttribute('aria-expanded'), 'true', 'A sharing request expands collapsed controls')
  await invitedExpert.getByRole('button', {name: 'Join audio'}).click()
  await invitedExpert.getByText('Microphone on').waitFor()
  await phoneFirst.getByRole('button', {name: 'Allow sharing', exact: true}).click()
  await connected(invitedExpert, phoneFirst)
  await phoneFirst.locator('#phone-mode-label').getByText('Sharing camera', {exact: true}).waitFor()
  console.log('PASS: Joining a phone-created room starts two-way audio and video')

  for (const viewport of [{width: 390, height: 844}, {width: 844, height: 390}, {width: 320, height: 568}]) {
    await phoneFirst.setViewportSize(viewport)
    const expanded = await phoneFirst.locator('#phone-controls-panel').boundingBox()
    await phoneFirst.getByRole('button', {name: 'Hide controls', exact: true}).click()
    assert.equal(await phoneFirst.locator('#phone-controls-content').isHidden(), true)
    assert.equal(await phoneFirst.locator('#phone-controls-toggle').getAttribute('aria-expanded'), 'false')
    const collapsed = await phoneFirst.locator('#phone-controls-panel').boundingBox()
    assert.ok(collapsed.height < expanded.height / 2, 'Collapsing must free up the camera view')
    assert.ok(collapsed.y >= 0 && collapsed.y + collapsed.height <= viewport.height)
    assert.equal(await phoneFirst.locator('#phone-mode-label').textContent(), 'Sharing camera')
    assert.equal(await invitedExpert.evaluate(() => document.querySelector('#live-video').srcObject.getVideoTracks()[0].readyState), 'live', 'Collapsing keeps video sharing active')
    if (viewport.width === 320) await phoneFirst.screenshot({path: 'test-results/phone-controls-collapsed-320.png'})
    await phoneFirst.getByRole('button', {name: 'Show controls', exact: true}).press('Enter')
    assert.equal(await phoneFirst.locator('#phone-controls-toggle').getAttribute('aria-expanded'), 'true')
    for (const selector of ['#mute-phone', '#clear-phone', '#end-phone', '#copy-link']) {
      const button = phoneFirst.locator(selector)
      const box = await button.boundingBox()
      assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
        `${selector} must remain inside ${viewport.width}x${viewport.height} after the SDK moves the canvas`)
      await button.click({trial: true})
    }
    await phoneFirst.locator('#clear-phone').click()
    await phoneFirst.getByText('Annotations cleared', {exact: true}).waitFor()
  }
  await phoneFirst.screenshot({path: 'test-results/phone-ar-controls-320.png'})
  await phoneFirst.locator('#mute-phone').click()
  await phoneFirst.getByText('You’re muted', {exact: true}).waitFor()
  console.log('PASS: Controls remain visible and usable in both orientations after the SDK moves the canvas')
  console.log('PASS: Keyboard and touch controls collapse without interrupting video and reopen on sharing requests')

  await phoneFirst.goto(`${baseUrl}/expert.html`)
  const row = phoneFirst.locator('#my-rooms-list li').filter({hasText: secondCode})
  await row.getByRole('button', {name: 'Return to room', exact: true}).click()
  await phoneFirst.waitForURL(`${baseUrl}/phone.html?room=${secondCode}`)
  await phoneFirst.getByRole('button', {name: 'Open camera', exact: true}).click()
  await connected(invitedExpert, phoneFirst)
  console.log('PASS: My rooms restores the camera connection for a phone-created room')
} finally {
  await browser.close()
}
