import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'

const base = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
const errors = []
async function context(mobile = false) {
  const context = await browser.newContext({permissions: ['camera', 'microphone'], viewport: {width: mobile ? 390 : 1280, height: 844},
    ...(mobile ? {isMobile: true, hasTouch: true} : {})})
  await context.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({contentType: 'text/javascript', body: 'window.XR8 = {}'}))
  await context.route('https://fonts.googleapis.com/**', route => route.abort())
  await context.addInitScript(() => {
    window.__cameraRequests = 0
    if (!navigator.mediaDevices) return
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = constraints => {
      if (constraints.video) window.__cameraRequests++
      return getUserMedia(constraints)
    }
  })
  context.on('page', page => { page.setDefaultTimeout(15_000); page.on('pageerror', error => errors.push(error.message)) })
  return context
}
async function home(page, mobile = false) {
  await page.goto(base)
  await page.getByText('Have a room code?', {exact: true}).waitFor()
  for (const actions of [page.locator('#home-hero .home-actions'), page.locator('.home-cta .home-actions')]) {
    const name = mobile ? 'Share my camera' : 'Create room'
    await actions.locator('a.primary').getByText(name, {exact: true}).waitFor()
    assert.equal(await actions.locator('a').first().textContent(), name)
  }
}
async function joinCode(page, code) {
  await page.getByLabel('Room code', {exact: true}).fill(code)
  await page.locator('.room-code-form').getByRole('button', {name: 'Join', exact: true}).click()
}
async function guestForm(page, code) {
  await page.waitForURL(`${base}/expert.html?room=${code}`)
  await page.locator('#guest-name-form').waitFor()
  assert.equal(await page.evaluate(() => window.__cameraRequests), 0)
}
try {
  const phoneContext = await context(), ownerContext = await context()
  const phoneUser = await signInContext(phoneContext, base)
  await signInContext(ownerContext, base)
  const phone = await phoneContext.newPage(), owner = await ownerContext.newPage()
  await phone.goto(`${base}/phone.html?simulate=1`)
  await phone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  await phone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const phoneCode = await phone.locator('#room-code').textContent()
  await owner.goto(`${base}/expert.html?create=1`)
  await owner.locator('#invite-info:not(.hidden)').waitFor()
  const openCode = await owner.locator('#invite-code').textContent()
  const signedHome = await phoneContext.newPage()
  await home(signedHome)
  await signedHome.getByRole('link', {name: phoneUser.username, exact: true}).waitFor()

  const desktopContext = await context(), desktop = await desktopContext.newPage()
  await home(desktop)
  for (const width of [320, 390, 1280]) {
    await desktop.setViewportSize({width, height: 844})
    assert.equal(await desktop.evaluate(() => document.documentElement.scrollWidth), width)
    if (width === 320) await desktop.screenshot({path: 'test-results/room-code-home-320.png', fullPage: true})
  }
  await joinCode(desktop, phoneCode.toLowerCase())
  await desktop.getByRole('heading', {name: `Room ${phoneCode} already has a camera`, exact: true}).waitFor()
  await desktop.getByRole('button', {name: 'Just watch', exact: true}).click()
  await guestForm(desktop, phoneCode)
  await desktop.locator('#guest-name-form').getByRole('button', {name: 'Join', exact: true}).click()
  await desktop.getByRole('heading', {name: `${phoneUser.username} invited you to take a look`, exact: true}).waitFor()
  assert.equal(await desktop.evaluate(() => window.__cameraRequests), 0)
  await home(desktop)
  await joinCode(desktop, openCode)
  await desktop.getByRole('button', {name: 'Share my camera', exact: true}).waitFor()
  await desktop.getByRole('button', {name: 'Just watch', exact: true}).click()
  await guestForm(desktop, openCode)
  console.log('PASS: Desktop users choose a role before camera access and see when the camera is taken')

  const mobileContext = await context(true), mobile = await mobileContext.newPage()
  await home(mobile, true)
  for (const width of [320, 390, 1280]) {
    await mobile.setViewportSize({width, height: 844})
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), width)
  }
  await mobile.setViewportSize({width: 390, height: 844})
  await mobile.getByLabel('Room code', {exact: true}).evaluate((input, code) => {
    const data = new DataTransfer(); data.setData('text', ` ${code.slice(0, 3).toLowerCase()} ${code.slice(3).toLowerCase()} `)
    input.dispatchEvent(new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: data}))
  }, openCode)
  assert.equal(await mobile.getByLabel('Room code', {exact: true}).inputValue(), openCode)
  await mobile.locator('.room-code-form').getByRole('button', {name: 'Join', exact: true}).click()
  await mobile.getByRole('heading', {name: `Room ${openCode} is waiting for a camera`, exact: true}).waitFor()
  assert.equal(mobile.url(), `${base}/`)
  await mobile.getByText(/Are you the one sharing what you see/).waitFor()
  await mobile.screenshot({path: 'test-results/room-code-choice-390.png', fullPage: true})
  await mobile.getByRole('button', {name: 'Use a different code', exact: true}).click()
  await mobile.getByText('Have a room code?', {exact: true}).waitFor()
  await joinCode(mobile, openCode)
  await mobile.getByRole('button', {name: 'Just watch', exact: true}).click()
  await guestForm(mobile, openCode)
  assert.equal((await (await ownerContext.request.get(`${base}/api/rooms/${openCode}/lookup`)).json()).camera, 'open')
  const phoneChoice = await mobileContext.newPage()
  await phoneChoice.goto(`${base}/phone.html`)
  await phoneChoice.getByText('I have a room code', {exact: true}).waitFor()
  await joinCode(phoneChoice, openCode)
  await phoneChoice.getByRole('heading', {name: `Room ${openCode} is waiting for a camera`, exact: true}).waitFor()
  assert.equal(await phoneChoice.evaluate(() => document.documentElement.scrollWidth), 390)
  await phoneChoice.screenshot({path: 'test-results/room-code-phone-choice-390.png'})
  await phoneChoice.getByRole('button', {name: 'Use a different code', exact: true}).click()
  await phoneChoice.getByLabel('Room code', {exact: true}).waitFor()
  await phoneChoice.close()
  await home(mobile, true)
  await joinCode(mobile, openCode)
  await mobile.getByRole('button', {name: 'Share my camera', exact: true}).click()
  await mobile.waitForURL(`${base}/phone.html?room=${openCode}`)
  await mobile.locator('#room-code').getByText(openCode, {exact: true}).waitFor()
  assert.equal((await (await ownerContext.request.get(`${base}/api/rooms/${openCode}/lookup`)).json()).camera, 'taken')
  assert.equal(await mobile.evaluate(() => window.__cameraRequests), 0, 'Choosing the camera role still requires the existing camera consent')
  const otherMobile = await mobileContext.newPage()
  await home(otherMobile, true)
  await joinCode(otherMobile, phoneCode)
  await otherMobile.getByRole('button', {name: 'Just watch', exact: true}).click()
  await guestForm(otherMobile, phoneCode)
  console.log('PASS: Mobile users can change codes or choose a role. Occupied cameras offer viewer access. Layout fits 320, 390 and 1280 px')

  const phoneEntry = await mobileContext.newPage()
  await phoneEntry.goto(`${base}/phone.html`)
  await phoneEntry.getByText('I have a room code', {exact: true}).waitFor()
  await joinCode(phoneEntry, phoneCode)
  await phoneEntry.getByRole('button', {name: 'Just watch', exact: true}).click()
  await guestForm(phoneEntry, phoneCode)
  const invalid = await desktopContext.newPage()
  await home(invalid)
  const missing = ['ZZZZZZ', 'YYYYYY', 'XXXXXX'].find(code => ![phoneCode, openCode].includes(code))
  await joinCode(invalid, missing)
  await invalid.getByRole('alert').getByText('The room doesn’t exist or the invite expired', {exact: true}).waitFor()
  assert.equal(invalid.url(), `${base}/`)
  for (const code of ['ABC', 'A/B?23']) {
    await joinCode(invalid, code)
    await invalid.getByRole('alert').getByText('A room code is 6 letters or digits. Please check it', {exact: true}).waitFor()
  }
  let release, requested
  const gate = new Promise(resolve => { release = resolve }), seen = new Promise(resolve => { requested = resolve })
  await desktopContext.route(`**/api/rooms/${missing}/lookup`, async route => {
    requested(); await gate; await route.fulfill({status: 429, json: {error: 'Too many attempts. Please try again later'}})
  })
  await joinCode(invalid, missing); await seen
  assert.equal(await invalid.locator('.room-code-form button[type="submit"]').isDisabled(), true)
  release()
  await invalid.getByRole('alert').getByText('Too many attempts. Please try again later', {exact: true}).waitFor()
  await desktopContext.unroute(`**/api/rooms/${missing}/lookup`)
  await desktopContext.route(`**/api/rooms/${missing}/lookup`, route => route.abort())
  await joinCode(invalid, missing)
  await invalid.getByRole('alert').getByText('Couldn’t check the room. Please try again', {exact: true}).waitFor()
  assert.equal(invalid.url(), `${base}/`)
  console.log('PASS: Guest routing, inline HTTP and network errors, pending submit lock and pasted code normalization')

  const blockedContext = await context(true), blocked = await blockedContext.newPage()
  let finishSdk
  const sdk = new Promise(resolve => { finishSdk = resolve })
  await blockedContext.route('**/engine-binary@1.0.0/dist/xr.js', async route => {
    await sdk
    await route.fulfill({contentType: 'text/javascript', body: 'window.XR8 = {XrDevice: {isDeviceBrowserCompatible: () => false}, XrConfig: {device: () => ({MOBILE_AND_HEADSETS: 1})}}'})
  })
  await blocked.goto(`${base}/phone.html?room=${phoneCode}`, {waitUntil: 'domcontentloaded'})
  await blocked.getByRole('button', {name: 'Watch this room instead', exact: true}).waitFor()
  await blocked.getByText('Another phone is already sharing in this room', {exact: true}).waitFor()
  finishSdk()
  await blocked.waitForFunction(() => !!window.XR8?.XrDevice)
  const watch = blocked.getByRole('button', {name: 'Watch this room instead', exact: true})
  await watch.waitFor(); assert.equal(await watch.isEnabled(), true)
  assert.equal(await blocked.locator('#phone-status').textContent(), 'Another phone is already sharing in this room')
  await watch.click(); await guestForm(blocked, phoneCode)
  await phone.close()
  await signedHome.waitForFunction(async code => (await (await fetch(`/api/rooms/${code}/lookup`)).json()).camera === 'open', phoneCode)
  const ownerOnly = await blockedContext.newPage()
  // A fresh tab of an unrelated guest has neither the creator account nor its camera token.
  await ownerOnly.goto(`${base}/phone.html?room=${phoneCode}`)
  await ownerOnly.getByText('Only the creator can continue with this invite', {exact: true}).waitFor()
  await ownerOnly.getByRole('button', {name: 'Watch this room instead', exact: true}).click()
  await guestForm(ownerOnly, phoneCode)
  assert.deepEqual(errors, [])
  console.log('PASS: ROLE_TAKEN and OWNER_ONLY errors retain the viewer option during delayed or unsupported SDK startup')
} finally { await browser.close() }
