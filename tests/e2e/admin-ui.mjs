import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {launchBrowser} from '../helpers/browser.mjs'
import {createAccounts} from '../../server/accounts.js'
import {testUser} from '../helpers/account.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const administrator = testUser()
const account = testUser()
const newPassword = 'new-password-for-admin-ui-test'
const database = createAccounts(process.env.DATABASE_FILE || fileURLToPath(new URL('../../data/pointhere.db', import.meta.url)))
try { await database.createAdmin(administrator.username, administrator.password) }
finally { database.close() }

const browser = await launchBrowser({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})
const adminContext = await browser.newContext({viewport: {width: 1280, height: 900}})
const normalContext = await browser.newContext({permissions: ['microphone']})
const visitorContext = await browser.newContext()
const adminPage = await adminContext.newPage()
const normalPage = await normalContext.newPage()
const visitorPage = await visitorContext.newPage()
for (const page of [adminPage, normalPage, visitorPage]) {
  page.setDefaultTimeout(10_000)
  page.setDefaultNavigationTimeout(15_000)
}
const row = (page, name) => page.locator('tbody tr').filter({has: page.getByRole('rowheader', {name, exact: true})})
const screenshot = name => fileURLToPath(new URL(`../../test-results/${name}.png`, import.meta.url))

async function signIn(page, user, next) {
  await page.goto(`${baseUrl}/login?next=${encodeURIComponent(next)}`)
  await page.getByLabel('Username', {exact: true}).fill(user.username)
  await page.getByLabel('Password', {exact: true}).fill(user.password)
  await page.locator('#agree').check()
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
}

try {
  await mkdir(new URL('../../test-results/', import.meta.url), {recursive: true})
  assert.equal((await normalContext.request.post(`${baseUrl}/api/register`, {data: account})).status(), 201)
  await signIn(adminPage, administrator, '/admin')
  await adminPage.waitForURL(`${baseUrl}/admin`)
  await row(adminPage, account.username).getByRole('button', {name: `Disable ${account.username}`, exact: true}).waitFor()

  // Admins reach the dashboard from the home page.
  await adminPage.goto(`${baseUrl}/`)
  await adminPage.getByRole('link', {name: 'Dashboard', exact: true}).click()
  await adminPage.waitForURL(`${baseUrl}/admin`)
  await adminPage.getByRole('heading', {name: 'Dashboard', exact: true}).waitFor()

  // Management pages expose metadata only, and narrow screens scroll the table rather than the page.
  for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 844}, {width: 320, height: 844}]) {
    await adminPage.setViewportSize(viewport)
    await adminPage.waitForTimeout(80)
    assert.equal(await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Admin layout must fit narrow screens')
    assert.equal(await adminPage.locator('video,audio,canvas').count(), 0, 'The admin page must not load media surfaces')
    await adminPage.screenshot({path: screenshot(`admin-users-${viewport.width}x${viewport.height}`)})
  }
  await adminPage.setViewportSize({width: 1280, height: 900})
  await row(adminPage, account.username).getByRole('button', {name: `Disable ${account.username}`, exact: true}).click()
  await row(adminPage, account.username).getByRole('cell', {name: 'Disabled', exact: true}).waitFor()
  assert.equal((await (await normalContext.request.get(`${baseUrl}/api/me`)).json()).user, null, 'Disabling invalidates the already-issued browser session')
  assert.equal((await normalContext.request.post(`${baseUrl}/api/login`, {data: account})).status(), 403)
  await row(adminPage, account.username).getByRole('button', {name: `Enable ${account.username}`, exact: true}).click()
  await row(adminPage, account.username).getByRole('cell', {name: 'Active', exact: true}).waitFor()
  assert.equal((await normalContext.request.post(`${baseUrl}/api/login`, {data: account})).status(), 200)
  console.log('PASS: Admin sign-in and account controls revoke sessions on deactivation and fit narrow screens')

  await row(adminPage, account.username).getByRole('button', {name: `Reset password ${account.username}`, exact: true}).click()
  const dialog = adminPage.getByRole('dialog')
  await dialog.getByText('Tell the user in person or by private message. It can’t be shown again after closing', {exact: true}).waitFor()
  const temporaryPassword = (await dialog.getByLabel('Temporary password', {exact: true}).textContent()).trim()
  assert.equal(temporaryPassword.length, 12)
  assert.equal((await (await normalContext.request.get(`${baseUrl}/api/me`)).json()).user, null, 'Resetting invalidates the old browser login')
  await dialog.getByRole('button', {name: 'Close', exact: true}).click()
  await dialog.waitFor({state: 'detached'})
  assert.equal(await adminPage.getByLabel('Temporary password', {exact: true}).count(), 0)
  assert.equal((await adminPage.locator('body').textContent()).includes(temporaryPassword), false, 'Closing removes the one-time password from the DOM')

  const originalNext = '/expert.html?create=1'
  await signIn(normalPage, {username: account.username, password: temporaryPassword}, originalNext)
  await normalPage.waitForURL(url => url.pathname === '/set-password')
  const passwordPageUrl = normalPage.url()
  assert.equal(new URL(passwordPageUrl).searchParams.get('next'), originalNext)
  assert.equal((await (await normalContext.request.get(`${baseUrl}/api/me`)).json()).mustChangePassword, true)
  let roomConnections = 0
  normalPage.on('websocket', ws => { if (new URL(ws.url()).pathname === '/ws') roomConnections++ })
  for (const requested of ['/phone.html', '/phone.html?room=ABC234', '/expert.html?create=1', '/expert.html?room=ABC234']) {
    await normalPage.goto(`${baseUrl}${requested}`)
    await normalPage.waitForURL(url => url.pathname === '/set-password')
    assert.equal(new URL(normalPage.url()).searchParams.get('next'), requested, 'Restricted pages preserve the original next path')
  }
  assert.equal(roomConnections, 0, 'Restricted pages must not start a room connection or camera script')
  await normalPage.goto(passwordPageUrl)
  await normalPage.getByLabel('New password', {exact: true}).waitFor()
  await normalPage.waitForFunction(() => !document.querySelector('#new-password').disabled)
  await normalPage.setViewportSize({width: 390, height: 844})
  assert.equal(await normalPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
  await normalPage.screenshot({path: screenshot('set-password-390x844')})
  await normalPage.setViewportSize({width: 1280, height: 900})
  await normalPage.screenshot({path: screenshot('set-password-1280x900')})

  await normalPage.getByLabel('New password', {exact: true}).fill('short')
  await normalPage.getByLabel('Confirm new password', {exact: true}).fill('short')
  await normalPage.getByRole('button', {name: 'Set a new password', exact: true}).click()
  await normalPage.getByRole('alert').getByText('Password must be at least 8 characters', {exact: true}).waitFor()
  await normalPage.getByLabel('New password', {exact: true}).fill(temporaryPassword)
  await normalPage.getByLabel('Confirm new password', {exact: true}).fill('different-password')
  await normalPage.getByRole('button', {name: 'Set a new password', exact: true}).click()
  await normalPage.getByRole('alert').getByText('The two passwords don’t match', {exact: true}).waitFor()
  await normalPage.getByLabel('Confirm new password', {exact: true}).fill(temporaryPassword)
  await normalPage.getByRole('button', {name: 'Set a new password', exact: true}).click()
  await normalPage.getByRole('alert').getByText('The new password must differ from the temporary one', {exact: true}).waitFor()
  await normalPage.getByLabel('New password', {exact: true}).fill(newPassword)
  await normalPage.getByLabel('Confirm new password', {exact: true}).fill(newPassword)
  await normalPage.getByRole('button', {name: 'Set a new password', exact: true}).click()
  await normalPage.waitForURL(url => url.pathname === '/expert.html')
  await normalPage.locator('#invite-info:not(.hidden)').waitFor()
  const roomCode = (await normalPage.locator('#invite-code').textContent()).trim()
  assert.match(roomCode, /^[A-Z2-9]{6}$/)
  assert.equal((await (await normalContext.request.get(`${baseUrl}/api/me`)).json()).mustChangePassword, false)
  assert.equal((await visitorContext.request.post(`${baseUrl}/api/login`, {data: {username: account.username, password: temporaryPassword}})).status(), 401)
  console.log('PASS: Closing the reset dialog clears the password. Restricted users resume room creation after setting a new password')

  await adminPage.getByRole('tab', {name: 'Rooms', exact: true}).click()
  await row(adminPage, roomCode).getByRole('cell', {name: account.username, exact: true}).waitFor()
  await row(adminPage, roomCode).getByRole('button', {name: `End room ${roomCode}`, exact: true}).click()
  await adminPage.getByText(`Room ${roomCode} ended`, {exact: true}).waitFor()
  await row(adminPage, roomCode).waitFor({state: 'detached'})
  await normalPage.getByText('An admin ended this room', {exact: true}).waitFor()

  await visitorPage.goto(`${baseUrl}/admin`)
  await visitorPage.waitForURL(`${baseUrl}/`)
  assert.equal((await visitorContext.request.post(`${baseUrl}/api/login`, {data: {username: account.username, password: newPassword}})).status(), 200)
  await visitorPage.goto(`${baseUrl}/admin`)
  await visitorPage.waitForURL(`${baseUrl}/`)
  console.log('PASS: Admin room list and closure notices, guest and user access restrictions, and sign-in with the new password')
} finally {
  await browser.close()
}
