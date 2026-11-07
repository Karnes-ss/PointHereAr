import assert from 'node:assert/strict'
import {WebSocket} from 'ws'
import {launchBrowser} from './helpers/browser.mjs'
import {testUser} from './helpers/account.mjs'
import {safeNext} from '../lib/session.ts'

for (const value of [null, [], 'https://evil.example', '//evil.example', '//pointhere.invalid/path', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/\r/evil.example']) {
  assert.equal(safeNext(value), '/', `Unsafe redirect: ${JSON.stringify(value)}`)
}
for (const value of ['/', '/phone.html?room=ABC234', '/expert.html?room=ABC234#view', '/路径?q=%20']) {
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
assert.equal(duplicate.body.error, '这个用户名已经有人用了')
assert.equal((await api('/api/register', {body: {username: 'a_b', password: 'long-enough'}})).body.error, '用户名要 4–20 位字母或数字')
assert.equal((await api('/api/register', {body: {username: testUser().username, password: 'short'}})).body.error, '密码至少 8 位')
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
assert.equal((await api('/api/login', {body: {username: 'nobody00', password: 'whatever-1'}})).body.error, '用户名或密码不对')
for (let attempt = 1; attempt <= 5; attempt++) {
  const failed = await api('/api/login', {body: {username: bob.username, password: 'wrong-password'}})
  assert.equal(failed.status, attempt < 5 ? 401 : 401)
  assert.equal(failed.body.error, attempt < 5 ? '用户名或密码不对' : '输错次数太多，请 10 分钟后再试')
}
const locked = await api('/api/login', {body: bob})
assert.equal(locked.status, 429)

// Both initiators require a session; both invited participants join without one.
assert.deepEqual(await firstMessage('role=expert&create=1'), {type: 'error', code: 'LOGIN_REQUIRED', message: '请先登录'})
assert.equal((await firstMessage('role=expert&create=1', registered.cookie)).type, 'joined')
assert.deepEqual(await firstMessage('role=phone'), {type: 'error', code: 'LOGIN_REQUIRED', message: '请先登录'})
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
  await page.getByRole('button', {name: '登录'}).click()
  await page.getByText('请填写用户名和密码').waitFor()
  await page.getByLabel('用户名').fill(alice.username)
  await page.getByLabel('密码', {exact: true}).fill(alice.password)
  await page.getByRole('button', {name: '登录'}).click()
  await page.getByText('请先阅读并同意').waitFor()
  await page.locator('#agree').check()
  await page.getByRole('button', {name: '登录'}).click()
  await page.waitForURL(/\/expert\.html\?/)
  await page.locator('#invite-info:not(.hidden)').waitFor({timeout: 10000})
  assert.equal((await page.locator('.who').textContent()).includes(alice.username), true)
  await page.goto(`${baseUrl}/login?next=/%09/evil.example`)
  await page.waitForURL(`${baseUrl}/`)
  await page.getByRole('button', {name: '退出登录'}).click()
  await page.waitForURL(`${baseUrl}/`)
  await page.getByRole('link', {name: '登录'}).waitFor()

  const pageCameraRoom = await firstMessage('role=phone', registered.cookie, true)
  const pageViewerRoom = await firstMessage('role=expert&create=1', registered.cookie, true)
  const guest = await browser.newContext()
  const guestPage = await guest.newPage()
  await guestPage.goto(`${baseUrl}/phone.html`)
  await guestPage.getByRole('heading', {name: '登录后才能创建房间'}).waitFor()
  assert.equal(await guestPage.getByRole('link', {name: '去登录'}).getAttribute('href'), '/login?next=/phone.html')
  await guestPage.getByLabel('房间码').fill(pageViewerRoom.room)
  await guestPage.getByRole('button', {name: '加入房间', exact: true}).click()
  await guestPage.locator('#room-code').getByText(pageViewerRoom.room).waitFor()
  await guestPage.goto(`${baseUrl}/expert.html?room=${pageCameraRoom.room}`)
  await guestPage.getByText('以访客身份加入').waitFor()
  await guestPage.getByRole('heading', {name: `${alice.username}邀请你帮忙看看`}).waitFor()
  await guestPage.goto(`${baseUrl}/login`)
  await guestPage.getByRole('button', {name: '用房间码加入'}).click()
  await guestPage.getByLabel('我来看画面').check()
  await guestPage.getByLabel('房间码').fill(pageCameraRoom.room)
  await guestPage.getByRole('button', {name: '加入房间', exact: true}).click()
  await guestPage.waitForURL(/expert\.html\?room=/)
  await guestPage.getByText('以访客身份加入').waitFor()
  await guest.close()

  const carol = testUser()
  await page.goto(`${baseUrl}/register`)
  await page.getByLabel('用户名').fill(carol.username)
  await page.getByLabel('密码', {exact: true}).fill(carol.password)
  await page.getByLabel('确认密码').fill('not-the-same')
  await page.locator('#agree').check()
  await page.getByRole('button', {name: '注册'}).click()
  await page.getByText('两次输入的密码不一样').waitFor()
  await page.getByLabel('确认密码').fill(carol.password)
  await page.getByRole('button', {name: '注册'}).click()
  await page.waitForURL(`${baseUrl}/`)
  await page.locator('.who').getByText(carol.username).waitFor()
} finally {
  liveFixtures.forEach(ws => ws.close())
  await browser.close()
}

console.log('PASS: 注册、重名、输入规则、登录与退出、连续输错锁定、双方发起需登录、受邀免登录与房间码入口、登录后回到原页面')
