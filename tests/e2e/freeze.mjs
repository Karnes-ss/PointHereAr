import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({headless: true})
const context = await browser.newContext()
await signInContext(context, baseUrl)
const phone = await context.newPage()
const guest = await browser.newContext({permissions: ['camera', 'microphone']})
const expert = await guest.newPage()

const fakeEngine = `
  (() => {
    let pipeline, tracking = 'LIMITED', camera, renderPaused = false, pointShift = 0, imageShift = 0, worldPointsAvailable = true, texture = true
    window.__setTracking = value => { tracking = value }
    window.__moveCamera = x => { camera.position.x = x }
    window.__setRenderPaused = value => { renderPaused = value }
    window.__shiftWorldPoints = value => { pointShift = value }
    window.__setWorldPointsAvailable = value => { worldPointsAvailable = value }
    window.__setImageShift = value => { imageShift = value }
    window.__setTexture = value => { texture = value }
    const module = () => ({})
    window.XR8 = {
      GlTextureRenderer: {pipelineModule: module},
      Threejs: {
        pipelineModule: module,
        xrScene: () => {
          camera = new window.THREE.PerspectiveCamera(60, 640 / 480, 0.01, 100)
          window.__arScene = new window.THREE.Scene()
          return {camera, scene: window.__arScene}
        },
      },
      XrController: {
        configure() {}, pipelineModule: module, updateCameraProjectionMatrix() {},
        hitTest: (x, y) => { window.__lastHit = [x, y]; return [{type: 'FEATURE_POINT', position: {x: 0, y: 0, z: -(window.__hitDepth || 1)}}] },
      },
      addCameraPipelineModules(modules) { pipeline = modules.find(item => item.name === 'remote-guidance') },
      run({canvas}) {
        canvas.width = 640; canvas.height = 480
        const ctx = canvas.getContext('2d')
        pipeline.onStart()
        setInterval(() => {
          const worldPoints = [
            {id: 'a', position: {x: -0.1 + pointShift, y: 0, z: -1}},
            {id: 'b', position: {x: 0.1 + pointShift, y: 0, z: -1}},
            {id: 'c', position: {x: pointShift, y: 0.1, z: -1}},
            {id: 'd', position: {x: pointShift, y: -0.1, z: -1}},
          ]
          pipeline.onUpdate({processCpuResult: {reality: {trackingStatus: tracking, worldPoints: worldPointsAvailable ? worldPoints : []}}})
          ctx.fillStyle = '#345'; ctx.fillRect(0, 0, 640, 480)
          ctx.save(); ctx.translate(imageShift, 0)
          // Non-repeating, broad texture survives video compression without ambiguous grid matches.
          let seed = 12345
          if (texture) for (let y = 0; y < 480; y += 16) for (let x = 0; x < 640; x += 16) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
            const shade = 35 + (seed >>> 24) % 180
            ctx.fillStyle = 'rgb(' + shade + ',' + shade + ',' + shade + ')'
            ctx.fillRect(x, y, 16, 16)
          }
          ctx.restore()
          if (!renderPaused) pipeline.onRender()
        }, 40)
      },
    }
  })()
`

try {
  await phone.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => {
    const url = route.request().url()
    const body = url.includes('xrextras.js')
      ? 'window.XRExtras = {FullWindowCanvas: {pipelineModule: () => ({})}, Loading: {pipelineModule: () => ({})}, RuntimeError: {pipelineModule: () => ({})}, PauseOnHidden: {pipelineModule: () => ({})}}'
      : url.includes('xr.js') ? fakeEngine : ''
    return route.fulfill({status: 200, contentType: 'text/javascript', body})
  })

  await phone.goto(`${baseUrl}/phone.html`)
  await phone.getByRole('button', {name: 'Open camera'}).click()
  // The room is created once the camera check passes, alongside the button becoming usable
  await phone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const code = (await phone.locator('#room-code').textContent()).trim()
  await openViewer(expert, `${baseUrl}/expert.html?room=${code}`)
  await phone.getByRole('button', {name: 'Allow sharing'}).click()
  const freezeButton = expert.getByRole('button', {name: 'Freeze'})
  await freezeButton.waitFor({state: 'visible'})
  await expert.waitForFunction(() => {
    const video = document.querySelector('#live-video')
    if (video.readyState < 2 || video.currentTime < 0.2 || !video.videoWidth) return false
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 120
    const ctx = canvas.getContext('2d'); ctx.drawImage(video, 0, 0, 160, 120)
    const pixels = ctx.getImageData(0, 0, 160, 120).data
    const shades = Array.from(pixels).filter((_, i) => i % 4 === 0)
    return Math.max(...shades) - Math.min(...shades) > 60
  }, null, {timeout: 15000})
  // Prepare tracking before starting the real four-second freeze deadline.
  await phone.evaluate(() => { window.__setTracking('NORMAL'); window.__setRenderPaused(true) })
  await phone.locator('#tracking-pill').getByText('Tracking', {exact: true}).waitFor()
  await freezeButton.click()
  await expert.locator('#freeze-stage:not(.hidden)').waitFor({timeout: 3000})
  await expert.getByText('Frozen · Loading a sharper image…').waitFor({timeout: 3000})
  await expert.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  const firstExpectedX = await expert.locator('#annotation-overlay').evaluate(overlay => 100 / overlay.width)
  await expert.getByText(/Got it. The annotation is placed when the sharper image is ready/).waitFor({timeout: 3000})
  await phone.evaluate(() => { window.__setImageShift(16); window.__setRenderPaused(false) })
  await expert.getByText(/\(1 total\)/).waitFor({timeout: 10000})
  // Marks are sized for their distance: the fake surface is 1 m away, against a 2.2 m reference
  assert.ok(Math.abs(await phone.evaluate(() => window.__arScene.children[0].scale.x) - 1 / 2.2) < 0.02, 'A near arrow must be smaller')
  const firstHit = await phone.evaluate(() => window.__lastHit)
  assert.ok(firstHit[0] > firstExpectedX + 0.01, 'Expert preview annotation should follow the shifted authoritative frame')
  await phone.evaluate(() => window.__shiftWorldPoints(0.08))
  await phone.waitForFunction(() => window.__arScene.children[0]?.position.x > 0.06, {timeout: 5000})
  await phone.evaluate(() => window.__shiftWorldPoints(0))
  await phone.waitForFunction(() => window.__arScene.children[0]?.position.x < 0.02, {timeout: 5000})

  await phone.evaluate(() => window.__setWorldPointsAvailable(false))
  await phone.getByText('Tracking · Check annotations').waitFor({timeout: 5000})
  assert.equal(await phone.evaluate(() => window.__arScene.children[0].visible), true, 'Temporary feature loss must not erase an arrow')
  await phone.evaluate(() => window.__setWorldPointsAvailable(true))
  await phone.getByText('Tracking · Adjusting annotations').waitFor({timeout: 5000})

  await phone.evaluate(() => window.__shiftWorldPoints(0.35))
  await phone.getByText('Tracking · Check annotations').waitFor({timeout: 5000})
  assert.ok(await phone.evaluate(() => window.__arScene.children[0].position.x < 0.12), 'Abrupt map correction must not jump the arrow')
  await phone.evaluate(() => window.__shiftWorldPoints(0))
  await phone.getByText('Tracking · Adjusting annotations').waitFor({timeout: 5000})

  await phone.evaluate(() => window.__setTracking('LIMITED'))
  await phone.getByText('Unstable · Annotations paused').waitFor({timeout: 5000})
  assert.equal(await phone.evaluate(() => window.__arScene.children[0].visible), true, 'Brief tracking fluctuation must not hide the arrow')
  await phone.locator('#tracking-pill').getByText('Detecting surroundings').waitFor({timeout: 5000})
  assert.equal(await phone.evaluate(() => window.__arScene.children[0].visible), false, 'Extended tracking loss must hide uncertain markers')
  await freezeButton.click()
  await expert.getByText('Frozen · Tap where you want to point').waitFor({timeout: 5000})
  await expert.getByText(/Frozen, but their phone is still detecting the surroundings/).waitFor({timeout: 5000})
  await expert.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await expert.getByText(/Their phone can’t detect the surroundings/).waitFor({timeout: 5000})

  await phone.evaluate(() => window.__setTracking('NORMAL'))
  await phone.getByText('Tracking').waitFor({timeout: 5000})
  assert.equal(await phone.evaluate(() => window.__arScene.children[0].visible), true, 'Recovered tracking must restore the arrow')
  await phone.evaluate(() => { window.__moveCamera(0.09); window.__hitDepth = 3 })
  await expert.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
  await expert.getByText(/\(2 total\)/).waitFor({timeout: 5000})
  assert.ok(Math.abs(await phone.evaluate(() => window.__arScene.children[1].scale.x) - 3 / 2.2) < 0.05, 'A far arrow must be larger')
  await phone.evaluate(() => { window.__hitDepth = 1 })

  await freezeButton.click()
  await expert.getByText('Frozen · Tap where you want to point').waitFor({timeout: 5000})
  await phone.evaluate(() => { window.__moveCamera(0.11); window.__setImageShift(28) })
  await phone.waitForTimeout(120)
  const expectedX = await expert.locator('#annotation-overlay').evaluate(overlay => 150 / overlay.width)
  await expert.locator('#annotation-overlay').click({position: {x: 150, y: 150}})
  await expert.getByText(/\(3 total\)/).waitFor({timeout: 5000})
  const secondHit = await phone.evaluate(() => window.__lastHit)
  assert.ok(secondHit[0] > expectedX + 0.01, 'Phone annotation should compensate for motion after the frozen frame')

  await freezeButton.click()
  await expert.getByText('Frozen · Tap where you want to point').waitFor({timeout: 5000})
  await phone.evaluate(() => window.__moveCamera(0.3))
  await expert.locator('#annotation-overlay').click({position: {x: 150, y: 150}})
  await expert.getByText(/Their phone moved/).waitFor({timeout: 5000})

  await freezeButton.click()
  await expert.getByText('Frozen · Tap where you want to point').waitFor({timeout: 5000})
  await expert.getByRole('button', {name: 'Draw', exact: true}).click()
  const overlayBox = await expert.locator('#annotation-overlay').boundingBox()
  await expert.mouse.move(overlayBox.x + 100, overlayBox.y + 160)
  await expert.mouse.down()
  await expert.mouse.move(overlayBox.x + 190, overlayBox.y + 220, {steps: 10})
  await expert.mouse.up()
  // The helper immediately refreshes its frozen frame after a stroke, so its success text is transient.
  // Wait for the actual fourth annotation and its geometry instead.
  await phone.waitForFunction(() => window.__arScene.children.length === 4 && window.__arScene.children.at(-1)?.children[0]?.geometry?.type === 'TubeGeometry', {timeout: 5000})
  assert.ok(await phone.evaluate(() => {
    const stroke = window.__arScene.children.at(-1)
    const positions = stroke?.children[0]?.geometry?.attributes?.position?.array
    return positions?.length > 0 && Array.from(positions).every(Number.isFinite)
  }), 'Spatial stroke geometry must contain finite positions')

  await phone.evaluate(() => { window.__moveCamera(0); window.__setImageShift(0); window.__setTexture(false) })
  await phone.waitForTimeout(120)
  await expert.getByRole('button', {name: 'Arrow', exact: true}).click()
  await freezeButton.click()
  await expert.getByText('Frozen · Tap where you want to point').waitFor({timeout: 5000})
  await phone.evaluate(() => window.__moveCamera(0.02))
  await expert.locator('#annotation-overlay').click({position: {x: 150, y: 150}})
  await expert.getByText(/\(5 total\)/).waitFor({timeout: 5000})

  await phone.evaluate(() => { window.__moveCamera(0); window.__setTexture(true) })
  await phone.waitForTimeout(120)
  await freezeButton.click()
  await expert.getByText('Frozen · Tap where you want to point').waitFor({timeout: 5000})
  await phone.evaluate(() => window.__setTracking('LIMITED'))
  await phone.getByText('Unstable · Annotations paused').waitFor({timeout: 5000})
  await expert.locator('#annotation-overlay').click({position: {x: 160, y: 160}})
  await expert.getByText(/The annotation is placed once it steadies/).waitFor({timeout: 5000})
  await phone.evaluate(() => window.__setTracking('NORMAL'))
  await expert.getByText(/\(6 total\)/).waitFor({timeout: 5000})

  console.log('PASS: Freeze alignment, jitter tolerance, placement after tracking recovers, motion rejection and spatial drawing')
} catch (error) {
  console.error('Freeze failure state:', await phone.locator('#phone-status').textContent(), await expert.locator('#expert-status').textContent(), await expert.locator('#video-status').textContent(), await expert.evaluate(() => {
    const video = document.querySelector('#live-video'), image = document.querySelector('#freeze-image'), overlay = document.querySelector('#annotation-overlay')
    return {video: [video.videoWidth, video.videoHeight], image: [image.naturalWidth, image.naturalHeight], overlay: [overlay.width, overlay.height]}
  }))
  throw error
} finally {
  await browser.close()
}
