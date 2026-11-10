import assert from 'node:assert/strict'
import {launchBrowser} from './helpers/browser.mjs'
import {signInContext} from './helpers/account.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})
const context = await browser.newContext({permissions: ['camera', 'microphone']})
await signInContext(context, baseUrl)

async function fakePage(compatible) {
  const page = await context.newPage()
  await page.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({
    status: 200,
    contentType: 'text/javascript',
    body: route.request().url().includes('xr.js') ? `
      window.XRExtras = {
        FullWindowCanvas: {pipelineModule: () => ({})},
        Loading: {pipelineModule: () => ({})},
        RuntimeError: {pipelineModule: () => ({})},
        PauseOnHidden: {pipelineModule: () => ({name: 'pauseonhidden'})},
      }
      window.XR8 = {
        XrConfig: {device: () => ({MOBILE_AND_HEADSETS: 'mobile-and-headsets'})},
        XrDevice: {isDeviceBrowserCompatible: () => ${compatible}},
        GlTextureRenderer: {pipelineModule: () => ({})},
        Threejs: {pipelineModule: () => ({})},
        XrController: {configure() {}, pipelineModule: () => ({})},
        addCameraPipelineModules(modules) { window.__moduleNames = modules.map(module => module.name) },
        run() {},
        stop() {},
      }
    ` : '',
  }))
  await page.goto(`${baseUrl}/phone.html`)
  return page
}

try {
  const desktop = await fakePage(false)
  await desktop.getByText(/这台设备或浏览器打不开空间相机/).waitFor()
  assert.equal(await desktop.locator('#start-ar').isDisabled(), true)
  assert.match(await desktop.locator('#room-code').textContent(), /^[A-Z2-9]{6}$/)

  const stalled = await fakePage(true)
  await stalled.clock.install()
  await stalled.getByRole('button', {name: '打开相机'}).click()
  await stalled.getByText('麦克风已开启').waitFor()
  assert.ok((await stalled.evaluate(() => window.__moduleNames)).includes('pauseonhidden'), 'The camera must reopen after the page was hidden')
  // Run every timer tick so the live room heartbeat is not mistaken for a 26-second silence.
  await stalled.clock.runFor(26_000)
  await stalled.getByText(/相机打开太久没反应/).waitFor()
  assert.equal(await stalled.getByRole('button', {name: '刷新后重试'}).isEnabled(), true)
  console.log('PASS: 不兼容设备明确提示，AR 引擎无响应时超时并提供重试')
} finally {
  await browser.close()
}
