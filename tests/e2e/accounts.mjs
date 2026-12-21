import assert from 'node:assert/strict'
import {WebSocket} from 'ws'
import {launchBrowser} from '../helpers/browser.mjs'
import {testUser} from '../helpers/account.mjs'
import {safeNext} from '../../src/lib/session.ts'
import {openViewer} from '../helpers/viewer.mjs'

for (const value of [null, [], 'https://evil.example', '//evil.example', '//pointhere.invalid/path', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/\r/evil.example']) {
  assert.equal(safeNext(value), '/', `Unsafe redirect: ${JSON.stringify(value)}`)
}
for (const value of ['/', '/phone.html?room=ABC234', '/expert.html?room=ABC234#view', '/\u8def\u5f84?q=%20']) {
  assert.equal(safeNext(value), value)
}
assert.equal(safeNext('/\t/evil.example', '/login'), '/login')

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const wsBase = baseUrl.replace(/^http/, 'ws')
const createdRooms = new Set()
const phoneTokens = new Map()
const liveFixtures = []

async function api(path, {body, cookie, type = 'application/json', method = 'POST'} = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {...(type ? {'Content-Type': type} : {}), ...(cookie ? {Cookie: cookie} : {})},
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body ?? {})) : undefined,
  })
  const setCookie = response.headers.get('set-cookie')
  return {status: response.status, body: await response.json(), cookie: setCookie?.split(';')[0], setCookie}
}

function firstMessage(query, cookie, keepOpen = false) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws?${query}`, cookie ? {headers: {Cookie: cookie}} : {})
    ws.once('message', data => {
      const message = JSON.parse(data.toString())
      if (message.type === 'joined') {
        if (query === 'role=phone' || query === 'role=expert&create=1') createdRooms.add(message.room)
        if (query.startsWith('role=phone')) phoneTokens.set(message.room, message.token)
      }
      if (keepOpen && message.type === 'joined') liveFixtures.push(ws)
      else ws.close()
      resolve(message)
    })
    ws.once('error', reject)
  })
}

// Register, duplicate names in any case, input rules
const alice = testUser()
const registered = await api('/api/register', {body: alice})
assert.equal(registered.status, 201)
assert.equal(registered.body.user.username, alice.username)
assert.match(registered.setCookie, /HttpOnly/)
assert.match(registered.setCookie, /SameSite=Lax/)
assert.equal((await api('/api/me', {method: 'GET', cookie: registered.cookie})).body.user.username, alice.username)
assert.equal((await api('/api/me', {method: 'GET'})).body.user, null)
const duplicate = await api('/api/register', {body: {username: alice.username.toUpperCase(), password: 'another-password'}})
assert.equal(duplicate.status, 409)
assert.equal(duplicate.body.error, 'That username is taken')
assert.equal((await api('/api/register', {body: {username: 'a_b', password: 'long-enough'}})).body.error, 'Username must be 4–20 letters or digits')
assert.equal((await api('/api/register', {body: {username: testUser().username, password: 'short'}})).body.error, 'Password must be at least 8 characters')
assert.equal((await api('/api/register', {body: alice, type: 'text/plain'})).status, 415)

// Sign in, sign out; the old session stops working
const signedIn = await api('/api/login', {body: alice})
assert.equal(signedIn.status, 200)
assert.ok(signedIn.cookie && signedIn.cookie !== registered.cookie)
const signedOut = await api('/api/logout', {cookie: signedIn.cookie})
assert.match(signedOut.setCookie, /Max-Age=0/)
assert.equal((await api('/api/me', {method: 'GET', cookie: signedIn.cookie})).body.user, null)
assert.equal((await api('/api/me', {method: 'GET', cookie: registered.cookie})).body.user.username, alice.username)

// Five wrong passwords lock that name for this address, even for the right password
const bob = testUser()
await api('/api/register', {body: bob})
assert.equal((await api('/api/login', {body: {username: 'nobody00', password: 'whatever-1'}})).body.error, 'Wrong username or password')
for (let attempt = 1; attempt <= 5; attempt++) {
  const failed = await api('/api/login', {body: {username: bob.username, password: 'wrong-password'}})
  assert.equal(failed.status, attempt < 5 ? 401 : 401)
  assert.equal(failed.body.error, attempt < 5 ? 'Wrong username or password' : 'Too many attempts. Please try again in 10 minutes')
}
const locked = await api('/api/login', {body: bob})
assert.equal(locked.status, 429)

// Both initiators require a session; both invited participants join without one.
assert.deepEqual(await firstMessage('role=expert&create=1'), {type: 'error', code: 'LOGIN_REQUIRED', message: 'Please sign in first'})
assert.equal((await firstMessage('role=expert&create=1', registered.cookie)).type, 'joined')
assert.deepEqual(await firstMessage('role=phone'), {type: 'error', code: 'LOGIN_REQUIRED', message: 'Please sign in first'})
const cameraRoom = await firstMessage('role=phone', registered.cookie)
assert.equal(cameraRoom.type, 'joined')
assert.equal((await firstMessage(`role=expert&room=${cameraRoom.room}`)).type, 'joined')
const viewerRoom = await firstMessage('role=expert&create=1', registered.cookie)
assert.equal((await firstMessage(`role=phone&room=${viewerRoom.room}`)).type, 'joined')

// Finish the socket fixtures before testing page creation: accounts now have a room limit.
for (const code of createdRooms) {
  await new Promise((resolve, reject) => {
    const token = phoneTokens.get(code)
    const ws = new WebSocket(`${wsBase}/ws?role=phone&room=${code}${token ? `&token=${token}` : ''}`)
    ws.on('error', reject)
    ws.on('message', data => {
      const msg = JSON.parse(data.toString())
      if (msg.type === 'joined') ws.send(JSON.stringify({type: 'end-room'}))
      if (msg.type === 'ended') { ws.close(); resolve() }
      if (msg.type === 'error') {
        ws.close()
        if (msg.code === 'ROOM_NOT_FOUND') resolve() // Empty fixtures may already have been reclaimed.
        else reject(new Error(msg.message))
      }
    })
  })
}

// Pages: an unsigned helper is sent to sign in and comes back to the room it asked for
const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
try {
  const context = await browser.newContext({permissions: ['camera', 'microphone']})
  const page = await context.newPage()
  await page.goto(`${baseUrl}/expert.html?create=1`)
  await page.waitForURL(/\/login\?next=/)
  await page.getByRole('button', {name: 'Sign in'}).click()
  await page.getByText('Enter your username and password').waitFor()
  await page.getByLabel('Username').fill(alice.username)
  await page.getByLabel('Password', {exact: true}).fill(alice.password)
  await page.getByRole('button', {name: 'Sign in'}).click()
  await page.getByText('Please read and accept').waitFor()
  await page.locator('#agree').check()
  await page.getByRole('button', {name: 'Sign in'}).click()
  await page.waitForURL(/\/expert\.html\?/)
  await page.locator('#invite-info:not(.hidden)').waitFor({timeout: 10000})
  assert.equal((await page.locator('.who').textContent()).includes(alice.username), true)
  await page.goto(`${baseUrl}/login?next=/%09/evil.example`)
  await page.waitForURL(`${baseUrl}/`)
  await page.getByRole('button', {name: 'Sign out'}).click()
  await page.waitForURL(`${baseUrl}/`)
  await page.getByRole('link', {name: 'Sign in'}).waitFor()

  const pageCameraRoom = await firstMessage('role=phone', registered.cookie, true)
  const pageViewerRoom = await firstMessage('role=expert&create=1', registered.cookie, true)
  const guest = await browser.newContext()
  const guestPage = await guest.newPage()
  await guestPage.goto(`${baseUrl}/phone.html`)
  await guestPage.getByRole('heading', {name: 'Sign in to create a room'}).waitFor()
  assert.equal(await guestPage.getByRole('link', {name: 'Sign in'}).getAttribute('href'), '/login?next=/phone.html')
  await guestPage.getByLabel('Room code').fill(pageViewerRoom.room)
  await guestPage.getByRole('button', {name: 'Join', exact: true}).click()
  await guestPage.getByRole('button', {name: 'Just watch', exact: true}).click()
  await guestPage.waitForURL(`${baseUrl}/expert.html?room=${pageViewerRoom.room}`)
  await guestPage.locator('#guest-name-form').getByRole('button', {name: 'Join', exact: true}).click()
  await guestPage.getByRole('heading', {name: `Join room ${pageViewerRoom.room}`, exact: true}).waitFor()
  await guestPage.getByText('In the room. Waiting for them to allow sharing', {exact: true}).waitFor()
  await openViewer(guestPage, `${baseUrl}/expert.html?room=${pageCameraRoom.room}`)
  await guestPage.getByText('Joining as a guest').waitFor()
  await guestPage.getByRole('heading', {name: `${alice.username} invited you to take a look`}).waitFor()
  await guestPage.goto(`${baseUrl}/login`)
  await guestPage.getByRole('button', {name: 'Join with a room code'}).click()
  await guestPage.getByLabel('View & annotate').check()
  await guestPage.getByLabel('Room code').fill(pageCameraRoom.room)
  await guestPage.getByRole('button', {name: 'Join room', exact: true}).click()
  await guestPage.waitForURL(/expert\.html\?room=/)
  await guestPage.getByText('Joining as a guest').waitFor()
  await guest.close()

  const carol = testUser()
  await page.goto(`${baseUrl}/register`)
  await page.getByLabel('Username').fill(carol.username)
  await page.getByLabel('Password', {exact: true}).fill(carol.password)
  await page.getByLabel('Confirm password').fill('not-the-same')
  await page.locator('#agree').check()
  await page.getByRole('button', {name: 'Create account'}).click()
  await page.getByText('The two passwords don’t match').waitFor()
  await page.getByLabel('Confirm password').fill(carol.password)
  await page.getByRole('button', {name: 'Create account'}).click()
  await page.waitForURL(`${baseUrl}/`)
  await page.locator('.who').getByText(carol.username).waitFor()
} finally {
  liveFixtures.forEach(ws => ws.close())
  await browser.close()
}

console.log('PASS: Registration, duplicate names, validation, sign-in, sign-out, lockouts, host authentication, guest access and return URLs')
