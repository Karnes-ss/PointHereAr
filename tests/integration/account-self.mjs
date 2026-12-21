import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createAccounts} from '../../server/accounts.js'
import {createApiHandler} from '../../server/api.js'
import {createRoomServer} from '../../server/rooms.js'
import {roomSocket} from '../helpers/socket.mjs'
import {signInContext, testUser} from '../helpers/account.mjs'
import {launchBrowser} from '../helpers/browser.mjs'

const directory = await mkdtemp(join(tmpdir(), 'pointhere-account-self-'))
const accounts = createAccounts(join(directory, 'test.db'))
const rooms = createRoomServer({accounts, iceServers: () => []})
const server = createServer(createApiHandler({accounts, roomServer: rooms}))
server.on('upgrade', rooms.upgrade)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const sockets = []
async function api(path, body, cookie, method = 'POST') {
  const response = await fetch(`${origin}${path}`, {method, headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})}, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined})
  return {status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0], setCookie: response.headers.get('set-cookie')}
}
function socket(query, cookie) {
  const client = roomSocket(origin.replace(/^http/, 'ws'), query, cookie)
  sockets.push(client)
  return client
}
const me = cookie => api('/api/me', null, cookie, 'GET')

try {
  assert.equal((await api('/api/account/password', {currentPassword: 'any', newPassword: 'new-password'})).status, 401)
  assert.equal((await api('/api/account/delete', {password: 'any'})).status, 401)
  const user = testUser()
  const registered = await api('/api/register', user)
  const second = await api('/api/login', user)
  const nextPassword = 'changed-password-2'
  assert.equal((await api('/api/account/password', {currentPassword: 'wrong', newPassword: nextPassword}, registered.cookie)).status, 401)
  for (const newPassword of [user.password, 'short', 'x'.repeat(129)]) {
    assert.equal((await api('/api/account/password', {currentPassword: user.password, newPassword}, registered.cookie)).status, 400)
  }
  assert.equal((await me(second.cookie)).body.user.username, user.username, 'Rejected changes keep existing sessions')
  const changed = await api('/api/account/password', {currentPassword: user.password, newPassword: nextPassword}, registered.cookie)
  assert.equal(changed.status, 200)
  assert.ok(changed.cookie && changed.cookie !== registered.cookie)
  for (const cookie of [registered.cookie, second.cookie]) assert.equal((await me(cookie)).body.user, null)
  assert.equal((await me(changed.cookie)).body.user.username, user.username)
  assert.equal((await api('/api/login', user)).status, 401)
  const additional = await api('/api/login', {...user, password: nextPassword})
  assert.equal(additional.status, 200)
  console.log('PASS: Password changes validate both passwords, reject reuse, revoke old sessions and issue a fresh session')

  const lockedUser = testUser()
  const locked = await api('/api/register', lockedUser)
  for (let i = 0; i < 5; i++) assert.equal((await api('/api/account/password', {currentPassword: 'wrong', newPassword: nextPassword}, locked.cookie)).status, 401)
  assert.equal((await api('/api/account/password', {currentPassword: lockedUser.password, newPassword: nextPassword}, locked.cookie)).status, 429)
  assert.equal((await api('/api/login', lockedUser)).status, 429, 'Password changes share the login failure lock')
  assert.equal((await api('/api/account/delete', {password: lockedUser.password}, locked.cookie)).status, 429)

  const restrictedUser = testUser()
  await api('/api/register', restrictedUser)
  const reset = await accounts.resetPassword(restrictedUser.username)
  const restricted = await api('/api/login', {...restrictedUser, password: reset.temporaryPassword})
  for (const path of ['/api/account/password', '/api/account/delete']) {
    const rejected = await api(path, {currentPassword: reset.temporaryPassword, newPassword: nextPassword, password: reset.temporaryPassword}, restricted.cookie)
    assert.equal(rejected.status, 403)
    assert.equal(rejected.body.error, 'Please set a new password first')
  }

  const raceUser = testUser()
  const race = await accounts.register(raceUser.username, raceUser.password)
  const inFlight = accounts.changePassword(race.token, raceUser.password, nextPassword, 'race')
  accounts.logout(race.token)
  await assert.rejects(inFlight, error => error.status === 401)
  assert.equal((await api('/api/login', raceUser)).status, 200, 'A revoked session cannot overwrite the password')
  console.log('PASS: Password changes respect login lockouts, restricted sessions and sign-out during a pending request')

  const phone = socket('role=phone', changed.cookie)
  const p = await phone.take('joined')
  const viewer = socket(`role=expert&room=${p.room}`)
  const viewerJoined = await viewer.take('joined'); await phone.take('join-request')
  phone.send({type: 'approve', participantId: viewerJoined.participantId}); await phone.take('approved'); await viewer.take('approved')
  const ownerViewer = socket('role=expert&create=1', changed.cookie)
  const e = await ownerViewer.take('joined')
  const guestPhone = socket(`role=phone&room=${e.room}`)
  await guestPhone.take('joined'); await guestPhone.take('join-request')
  guestPhone.send({type: 'approve', participantId: e.participantId}); await guestPhone.take('approved'); await ownerViewer.take('approved')
  const pending = socket('role=phone', changed.cookie)
  const waiting = await pending.take('joined')
  const other = await api('/api/register', testUser())
  const unrelated = socket('role=phone', other.cookie)
  const untouched = await unrelated.take('joined')
  assert.equal((await api('/api/account/delete', {password: 'wrong'}, changed.cookie)).status, 401)
  assert.equal((await me(changed.cookie)).body.user.username, user.username)
  const deleted = await api('/api/account/delete', {password: nextPassword}, changed.cookie)
  assert.equal(deleted.status, 200)
  assert.match(deleted.setCookie, /Max-Age=0/)
  for (const client of [phone, viewer, ownerViewer, guestPhone, pending]) {
    const ended = await client.take('ended')
    assert.equal(ended.code, 'ACCOUNT_DELETED')
    assert.equal(ended.reason, 'The host deleted their account, so the room ended')
  }
  for (const code of [p.room, e.room, waiting.room]) assert.equal(rooms.rooms.has(code), false)
  assert.equal(rooms.rooms.has(untouched.room), true)
  for (const cookie of [changed.cookie, additional.cookie]) assert.equal((await me(cookie)).body.user, null)
  assert.equal((await api('/api/login', {...user, password: nextPassword})).status, 401)
  assert.equal(accounts.listUsers().some(account => account.username === user.username), false)
  assert.equal((await socket(`role=phone&room=${p.room}&token=${p.token}`).take('error')).code, 'ROOM_NOT_FOUND')
  const admin = testUser()
  await accounts.createAdmin(admin.username, admin.password)
  const adminLogin = await api('/api/login', admin)
  const denied = await api('/api/account/delete', {password: admin.password}, adminLogin.cookie)
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error, 'Admin accounts must be removed by another admin')
  assert.equal((await me(adminLogin.cookie)).body.user.role, 'admin')
  console.log('PASS: Account deletion revokes credentials and sessions, closes all owned rooms and preserves other rooms. Admins cannot delete themselves')
} finally {
  await Promise.all(sockets.map(client => client.close()))
  rooms.close()
  await new Promise(resolve => server.close(resolve))
  accounts.close()
  await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
}

const base = process.env.BASE_URL || 'http://localhost:5173'
const browser = await launchBrowser({headless: true})
try {
  const context = await browser.newContext({viewport: {width: 1280, height: 900}})
  const user = await signInContext(context, base)
  const oldContext = await browser.newContext()
  await oldContext.addCookies(await context.cookies(base))
  const page = await context.newPage()
  await page.goto(base)
  assert.equal(await page.getByRole('link', {name: user.username, exact: true}).getAttribute('href'), '/account')
  await page.getByRole('link', {name: user.username, exact: true}).click()
  await page.getByRole('heading', {name: 'Account', exact: true}).waitFor()
  await page.waitForFunction(() => !document.querySelector('#current-password').disabled)
  await mkdir(new URL('../../test-results/', import.meta.url), {recursive: true})
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({width, height: 900})
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
    await page.screenshot({path: fileURLToPath(new URL(`../../test-results/account-${width}.png`, import.meta.url)), fullPage: true})
  }
  const passwordForm = page.getByRole('form', {name: 'Change password', exact: true})
  const nextPassword = 'new-password-from-account-page'
  await page.getByLabel('Current password', {exact: true}).fill('wrong-password')
  await page.getByLabel('New password', {exact: true}).fill(nextPassword)
  await page.getByLabel('Confirm new password', {exact: true}).fill('different-password')
  await passwordForm.getByRole('button', {name: 'Change password', exact: true}).click()
  await passwordForm.getByRole('alert').getByText('The two passwords don’t match', {exact: true}).waitFor()
  await page.getByLabel('Confirm new password', {exact: true}).fill(nextPassword)
  await passwordForm.getByRole('button', {name: 'Change password', exact: true}).click()
  await passwordForm.getByRole('alert').getByText('Wrong username or password', {exact: true}).waitFor()
  await page.getByLabel('Current password', {exact: true}).fill(user.password)
  await passwordForm.getByRole('button', {name: 'Change password', exact: true}).click()
  await page.getByRole('status').getByText('Password changed. Other devices have been signed out', {exact: true}).waitFor()
  assert.equal((await (await context.request.get(`${base}/api/me`)).json()).user.username, user.username)
  assert.equal((await (await oldContext.request.get(`${base}/api/me`)).json()).user, null)
  const visitor = await oldContext.newPage()
  await visitor.goto(`${base}/account`)
  await visitor.waitForURL(url => url.pathname === '/login')
  assert.equal(new URL(visitor.url()).searchParams.get('next'), '/account')
  const deleteButton = page.getByRole('button', {name: 'Delete account', exact: true})
  assert.equal(await deleteButton.isDisabled(), true)
  await page.getByLabel('Password', {exact: true}).fill(nextPassword)
  assert.equal(await deleteButton.isDisabled(), true, 'Deletion needs explicit acknowledgement')
  await page.getByLabel('I understand this can’t be undone', {exact: true}).check()
  await deleteButton.click()
  await page.waitForURL(`${base}/`)
  await page.getByRole('link', {name: 'Sign in', exact: true}).waitFor()
  assert.equal((await (await context.request.get(`${base}/api/me`)).json()).user, null)
  assert.equal((await context.request.post(`${base}/api/login`, {data: {...user, password: nextPassword}})).status(), 401)
  console.log('PASS: Account navigation, layout, password validation, remote sign-out, guest redirects and confirmed deletion')
} finally { await browser.close() }
