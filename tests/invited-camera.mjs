import assert from 'node:assert/strict'
import {launchBrowser} from './helpers/browser.mjs'
import {signInContext} from './helpers/account.mjs'
import {openViewer} from './helpers/viewer.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})
const context = await browser.newContext({permissions: ['camera', 'microphone']})
await signInContext(context, baseUrl)
const fakeEngine = `
  window.XRExtras = {
    FullWindowCanvas: {pipelineModule: () => ({})},
    Loading: {pipelineModule: () => ({})},
    RuntimeError: {pipelineModule: () => ({})},
    PauseOnHidden: {pipelineModule: () => ({})},
  }
  let pipeline
  window.XR8 = {
    GlTextureRenderer: {pipelineModule: () => ({})},
    Threejs: {
      pipelineModule: () => ({}),
      xrScene: () => ({camera: new window.THREE.PerspectiveCamera(60, 4 / 3, .01, 100), scene: new window.THREE.Scene()}),
    },
    XrController: {configure() {}, pipelineModule: () => ({}), updateCameraProjectionMatrix() {}},
    addCameraPipelineModules(modules) { pipeline = modules.find(item => item.name === 'remote-guidance') },
    run({canvas}) {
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
  console.log('PASS: 标注端先建房，手机确认后直接开启 AR、语音和视频')

  // The invited page reloads, as phones often do after time in the background. It rejoins without
  // asking again, but the camera only starts on a tap, so the page must offer that tap.
  await phone.reload()
  await phone.getByText('They’re still in the room. Tap “Open camera” to keep sharing', {exact: true}).waitFor()
  await phone.getByRole('button', {name: 'Open camera', exact: true}).click()
  await connected(expert, phone)
  console.log('PASS: 受邀手机页面重新加载后提示并可一键重新打开相机，画面恢复')

  const phoneFirst = await cameraPage(`${baseUrl}/phone.html`)
  await phoneFirst.getByRole('button', {name: 'Open camera'}).click()
  await phoneFirst.getByText('Microphone on').waitFor()
  await phoneFirst.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const secondCode = (await phoneFirst.locator('#room-code').textContent()).trim()
  const invitedExpert = await guest.newPage()
  await openViewer(invitedExpert, `${baseUrl}/expert.html?room=${secondCode}`)
  await invitedExpert.getByRole('button', {name: 'Join audio'}).click()
  await invitedExpert.getByText('Microphone on').waitFor()
  await phoneFirst.getByRole('button', {name: 'Allow sharing', exact: true}).click()
  await connected(invitedExpert, phoneFirst)
  console.log('PASS: 相机端先建房，标注端加入并开启双向语音、视频')
} finally {
  await browser.close()
}
