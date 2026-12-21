import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'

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
  for (const mobile of [false, true]) {
    const creator = await browser.newContext({viewport: {width: mobile ? 390 : 1280, height: 844}, ...(mobile ? {isMobile: true, hasTouch: true} : {})})
    await signInContext(creator, base)
    let cameraRequests = 0
    await creator.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({contentType: 'text/javascript', body: 'window.XR8 = {}'}))
    await creator.addInitScript(() => {
      window.__cameraRequests = 0
      const media = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = constraints => {
        if (constraints.video) window.__cameraRequests++
        return media(constraints)
      }
    })
    const page = await creator.newPage()
    await page.goto(base)
    await page.locator('#home-hero').getByRole('link', {name: 'Create room', exact: true}).click()
    await page.waitForURL(`${base}/create`)
    await page.getByRole('link', {name: 'Share my camera', exact: true}).waitFor()
    await page.getByRole('link', {name: 'Watch & annotate', exact: true}).waitFor()
    assert.deepEqual((await (await creator.request.get(`${base}/api/rooms/mine`)).json()).rooms, [])
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({width, height: 844})
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    }
    await page.setViewportSize({width: mobile ? 390 : 1280, height: 844})
    if (mobile) await page.screenshot({path: 'test-results/create-role-choice-390.png'})
    await page.getByRole('link', {name: 'Share my camera', exact: true}).click()
    await page.getByRole('button', {name: 'Open camera', exact: true}).waitFor()
    await page.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
    const code = await page.locator('#room-code').textContent()
    const rooms = (await (await creator.request.get(`${base}/api/rooms/mine`)).json()).rooms
    assert.equal(rooms.find(room => room.code === code).createdBy, 'phone')
    assert.equal(await page.locator('#phone-mode-label').textContent(), 'Camera off')
    cameraRequests = await page.evaluate(() => window.__cameraRequests)
    assert.equal(cameraRequests, 0, 'Choosing the camera role offers an explicit Open camera action before permission')
    await page.goto(`${base}/create`)
    await page.getByRole('link', {name: 'My rooms', exact: true}).click()
    await page.locator('#my-rooms-list li').filter({hasText: code}).getByRole('button', {name: 'Return to room', exact: true}).click()
    await page.waitForURL(`${base}/phone.html?room=${code}`)
    await page.locator('#room-code').getByText(code, {exact: true}).waitFor()
    assert.equal(await page.evaluate(() => window.__cameraRequests), 0)
    assert.equal((await creator.request.post(`${base}/api/rooms/${code}/end`, {data: {}})).status(), 200)
    await page.goto(`${base}/create`)
    await page.getByRole('link', {name: 'Watch & annotate', exact: true}).click()
    await page.locator('#invite-info:not(.hidden)').waitFor()
    const viewerCode = await page.locator('#invite-code').textContent()
    assert.equal((await (await creator.request.get(`${base}/api/rooms/mine`)).json()).rooms.find(room => room.code === viewerCode).createdBy, 'expert')
    assert.equal(await page.evaluate(() => window.__cameraRequests), 0)
    await creator.close()
  }
  console.log('PASS: Invitees on phones and desktops choose a role before reserving the camera or requesting access')
  console.log('PASS: Room creators choose a role on both devices. Only camera users see the camera prompt')
} finally { await browser.close() }
