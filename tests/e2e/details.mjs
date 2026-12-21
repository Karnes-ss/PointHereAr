import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {dropHeight, DROP_MS} from '../../src/client/ar/drop.js'
import {signInContext} from '../helpers/account.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'

// Arrow drop: starts a full fall above, lands at 40%, bounces twice, rests after one second
assert.equal(dropHeight(0), 1)
assert.ok(Math.abs(dropHeight(DROP_MS * 0.4)) < 1e-9)
assert.ok(Math.abs(dropHeight(DROP_MS * 0.58) - 10 / 70) < 1e-9)
assert.ok(Math.abs(dropHeight(DROP_MS * 0.86) - 3 / 70) < 1e-9)
assert.equal(dropHeight(DROP_MS), 0)
assert.equal(dropHeight(DROP_MS * 5), 0)
for (let ms = 0; ms < DROP_MS * 0.4; ms += 20) assert.ok(dropHeight(ms + 20) <= dropHeight(ms), 'the fall only goes down')

const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
try {
  // Invite countdown, the last two minutes, and the expired card (fake clock)
  const clockContext = await browser.newContext()
  await signInContext(clockContext, baseUrl)
  // Fast-forward also skips the heartbeat deadline. Keep this countdown-only
  // socket open so recovery cannot overwrite the expired card between checks.
  // Real socket closure and recovery are covered separately in reconnect.mjs.
  await clockContext.addInitScript(() => {
    const close = WebSocket.prototype.close
    WebSocket.prototype.close = function (...args) {
      if (new URL(this.url).pathname === '/ws') return
      return close.apply(this, args)
    }
  })
  const clockPage = await clockContext.newPage()
  await clockPage.clock.install()
  await clockPage.goto(`${baseUrl}/expert.html?create=1`)
  await clockPage.locator('#invite-info:not(.hidden)').waitFor({timeout: 10000})
  assert.match(await clockPage.locator('#invite-expiry').textContent(), /^Expires in 1[45]:\d\d\.$/)
  await clockPage.clock.fastForward('13:30')
  assert.equal(await clockPage.locator('#invite-expiry').evaluate(element => element.classList.contains('soon')), true)
  assert.match(await clockPage.locator('#invite-expiry').textContent(), /^Expires in [01]:\d\d\.$/)
  await clockPage.clock.fastForward('02:00')
  // Read together because the page's own polling timers use the fake clock too.
  const expired = await clockPage.evaluate(() => ({title: document.querySelector('#lobby-title').textContent, hidden: document.querySelector('#invite-info').classList.contains('hidden'), button: document.querySelector('#create-room').textContent}))
  assert.deepEqual(expired, {title: 'Invite expired', hidden: true, button: 'Create a new room'})
  await clockContext.close()

  // Consent page: a camera-off frame until the camera starts; a hidden phone page answers a pause at once
  const helperContext = await browser.newContext({permissions: ['camera', 'microphone']})
  await signInContext(helperContext, baseUrl)
  const expert = await helperContext.newPage()
  await expert.goto(`${baseUrl}/expert.html?create=1`)
  await expert.locator('#invite-info:not(.hidden)').waitFor({timeout: 10000})
  const code = (await expert.locator('#invite-code').textContent()).trim()

  const phoneContext = await browser.newContext({permissions: ['camera', 'microphone']})
  // Desktop simulation must not depend on a real AR CDN download completing.
  await phoneContext.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({
    status: 200, contentType: 'text/javascript', body: 'window.XR8 = {}',
  }))
  const phone = await phoneContext.newPage()
  await phone.goto(`${baseUrl}/phone.html?room=${code}&simulate=1`)
  await phone.locator('#join-request:not(.hidden)').waitFor({timeout: 10000})
  await phone.locator('#camera-off:not(.hidden)').getByText('Camera off').waitFor()
  await phone.getByText('They see nothing until you allow it').waitFor()
  await phone.getByRole('button', {name: 'Desktop simulation'}).click()
  await phone.locator('#camera-off.hidden').waitFor({state: 'attached'})
  await phone.getByRole('button', {name: 'Allow sharing'}).click()
  await expert.getByText('You’re connected. Click “Freeze” to point at something').waitFor({timeout: 20000})

  await phone.evaluate(() => Object.defineProperty(document, 'hidden', {configurable: true, get: () => true}))
  await expert.getByRole('button', {name: 'Freeze'}).click()
  await expert.getByText('Their phone switched apps or locked. Ask them to return to the page').waitFor({timeout: 3000})
  await phone.getByText('They tried to pause the view, but this page wasn’t in front. Keep this page open').waitFor()
} finally {
  await browser.close()
}

console.log('PASS: Arrow bounce, invite countdown and expiry, camera placeholder and freeze feedback for backgrounded phones')
