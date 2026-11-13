import assert from 'node:assert/strict'
import {launchBrowser} from './helpers/browser.mjs'
import {signInContext} from './helpers/account.mjs'

const base = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({headless: true})
try {
  const owner = await browser.newContext()
  await signInContext(owner, base)
  const host = await owner.newPage()
  await host.route('**/api/share-origin', route => route.fulfill({json: {origin: 'https://example.org'}}))
  await host.goto(`${base}/expert.html?create=1`)
  await host.locator('#invite-info:not(.hidden)').waitFor()
  const activeCode = await host.locator('#invite-code').textContent()
  await host.waitForFunction(() => document.querySelector('#invite-link').textContent.startsWith('https://example.org/'))
  assert.match(await host.locator('#invite-link').textContent(), new RegExp(`/join\\?room=${activeCode}$`))

  for (const mobile of [false, true]) {
    const guest = await browser.newContext({viewport: {width: mobile ? 390 : 1280, height: 844}, ...(mobile ? {hasTouch: true, isMobile: true} : {})})
    await guest.addInitScript(() => {
      window.__cameraRequests = 0
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = constraints => {
        if (constraints.video) window.__cameraRequests++
        return getUserMedia(constraints)
      }
    })
    const page = await guest.newPage()
    await page.goto(`${base}/join?room=${activeCode}`)
    await page.getByRole('button', {name: 'Share my camera', exact: true}).waitFor()
    await page.getByRole('button', {name: 'Just watch', exact: true}).waitFor()
    assert.equal(await page.evaluate(() => window.__cameraRequests), 0)
    assert.equal((await (await owner.request.get(`${base}/api/rooms/${activeCode}/lookup`)).json()).camera, 'open')
    await page.getByRole('button', {name: 'Just watch', exact: true}).click()
    await page.waitForURL(`${base}/expert.html?room=${activeCode}`)
    await page.locator('#guest-name-form').waitFor()
    assert.equal(await page.evaluate(() => window.__cameraRequests), 0)
    if (mobile) {
      await page.goto(`${base}/login`)
      await page.getByRole('button', {name: 'Join with a room code', exact: true}).click()
      assert.equal(await page.getByRole('radio', {name: 'Share my camera', exact: true}).isChecked(), false)
      assert.equal(await page.getByRole('radio', {name: 'View & annotate', exact: true}).isChecked(), false)
      await page.getByLabel('Room code', {exact: true}).fill(activeCode)
      await page.getByRole('button', {name: 'Join room', exact: true}).click()
      await page.getByRole('alert').getByText('Choose whether to share your camera or view & annotate', {exact: true}).waitFor()
      await page.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({contentType: 'text/javascript', body: 'window.XR8 = {}'}))
      await page.goto(`${base}/join?room=${activeCode}`)
      await page.getByRole('button', {name: 'Share my camera', exact: true}).click()
      await page.waitForURL(`${base}/phone.html?room=${activeCode}`)
      await page.locator('#room-code').getByText(activeCode).waitFor()
      assert.equal(await page.evaluate(() => window.__cameraRequests), 0)
    }
    await guest.close()
  }
  console.log('PASS: 房间邀请在手机和电脑明确选择拍摄或观看，选择前不占拍摄位且不请求摄像头')
} finally { await browser.close() }
