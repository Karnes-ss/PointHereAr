import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {createAccounts} from '../server/accounts.js'
import {testUser} from './helpers/account.mjs'

const baseUrl = process.env.BASE_URL || 'http://localhost:5173'
const administrator = testUser()
const account = testUser()
const newPassword = 'new-password-for-admin-ui-test'
const database = createAccounts(process.env.DATABASE_FILE || fileURLToPath(new URL('../data/pointhere.db', import.meta.url)))
try { await database.createAdmin(administrator.username, administrator.password) }
finally { database.close() }

const browser = await chromium.launch({
  headless: true,
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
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
const screenshot = name => fileURLToPath(new URL(`../test-results/${name}.png`, import.meta.url))

async function signIn(page, user, next) {
  await page.goto(`${baseUrl}/login?next=${encodeURIComponent(next)}`)
  await page.getByLabel('用户名', {exact: true}).fill(user.username)
  await page.getByLabel('密码', {exact: true}).fill(user.password)
  await page.locator('#agree').check()
  await page.getByRole('button', {name: '登录', exact: true}).click()
}

try {
  await mkdir(new URL('../test-results/', import.meta.url), {recursive: true})
  assert.equal((await normalContext.request.post(`${baseUrl}/api/register`, {data: account})).status(), 201)
  await signIn(adminPage, administrator, '/admin')
  await adminPage.waitForURL(`${baseUrl}/admin`)
  await row(adminPage, account.username).getByRole('button', {name: `停用 ${account.username}`, exact: true}).waitFor()

  // Management pages expose metadata only, and narrow screens scroll the table rather than the page.
  for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 844}, {width: 320, height: 844}]) {
    await adminPage.setViewportSize(viewport)
    await adminPage.waitForTimeout(80)
    assert.equal(await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Admin layout must fit narrow screens')
    assert.equal(await adminPage.locator('video,audio,canvas').count(), 0, 'The admin page must not load media surfaces')
    await adminPage.screenshot({path: screenshot(`admin-users-${viewport.width}x${viewport.height}`)})
  }
  await adminPage.setViewportSize({width: 1280, height: 900})
  await row(adminPage, account.username).getByRole('button', {name: `停用 ${account.username}`, exact: true}).click()
  await row(adminPage, account.username).getByRole('cell', {name: '已停用', exact: true}).waitFor()
  assert.equal((await (await normalContext.request.get(`${baseUrl}/api/me`)).json()).user, null, 'Disabling invalidates the already-issued browser session')
  assert.equal((await normalContext.request.post(`${baseUrl}/api/login`, {data: account})).status(), 403)
  await row(adminPage, account.username).getByRole('button', {name: `启用 ${account.username}`, exact: true}).click()
  await row(adminPage, account.username).getByRole('cell', {name: '正常', exact: true}).waitFor()
  assert.equal((await normalContext.request.post(`${baseUrl}/api/login`, {data: account})).status(), 200)
  console.log('PASS: 管理员真实登录与用户表操作，停用注销旧会话，启用后可登录，窄屏无横向溢出')

  await row(adminPage, account.username).getByRole('button', {name: `重置密码 ${account.username}`, exact: true}).click()
  const dialog = adminPage.getByRole('dialog')
  await dialog.getByText('请当面或私信告诉用户，关掉后无法再查看', {exact: true}).waitFor()
  const temporaryPassword = (await dialog.getByLabel('临时密码', {exact: true}).textContent()).trim()
  assert.equal(temporaryPassword.length, 12)
  assert.equal((await (await normalContext.request.get(`${baseUrl}/api/me`)).json()).user, null, 'Resetting invalidates the old browser login')
  await dialog.getByRole('button', {name: '关闭', exact: true}).click()
  await dialog.waitFor({state: 'detached'})
  assert.equal(await adminPage.getByLabel('临时密码', {exact: true}).count(), 0)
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
  await normalPage.getByLabel('新密码', {exact: true}).waitFor()
  await normalPage.waitForFunction(() => !document.querySelector('#new-password').disabled)
  await normalPage.setViewportSize({width: 390, height: 844})
  assert.equal(await normalPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
  await normalPage.screenshot({path: screenshot('set-password-390x844')})
  await normalPage.setViewportSize({width: 1280, height: 900})
  await normalPage.screenshot({path: screenshot('set-password-1280x900')})

  await normalPage.getByLabel('新密码', {exact: true}).fill('short')
  await normalPage.getByLabel('确认新密码', {exact: true}).fill('short')
  await normalPage.getByRole('button', {name: '设置新密码', exact: true}).click()
  await normalPage.getByRole('alert').getByText('密码至少 8 位', {exact: true}).waitFor()
  await normalPage.getByLabel('新密码', {exact: true}).fill(temporaryPassword)
  await normalPage.getByLabel('确认新密码', {exact: true}).fill('different-password')
  await normalPage.getByRole('button', {name: '设置新密码', exact: true}).click()
  await normalPage.getByRole('alert').getByText('两次输入的密码不一样', {exact: true}).waitFor()
  await normalPage.getByLabel('确认新密码', {exact: true}).fill(temporaryPassword)
  await normalPage.getByRole('button', {name: '设置新密码', exact: true}).click()
  await normalPage.getByRole('alert').getByText('新密码不能和临时密码相同', {exact: true}).waitFor()
  await normalPage.getByLabel('新密码', {exact: true}).fill(newPassword)
  await normalPage.getByLabel('确认新密码', {exact: true}).fill(newPassword)
  await normalPage.getByRole('button', {name: '设置新密码', exact: true}).click()
  await normalPage.waitForURL(url => url.pathname === '/expert.html')
  await normalPage.locator('#invite-info:not(.hidden)').waitFor()
  const roomCode = (await normalPage.locator('#invite-code').textContent()).trim()
  assert.match(roomCode, /^[A-Z2-9]{6}$/)
  assert.equal((await (await normalContext.request.get(`${baseUrl}/api/me`)).json()).mustChangePassword, false)
  assert.equal((await visitorContext.request.post(`${baseUrl}/api/login`, {data: {username: account.username, password: temporaryPassword}})).status(), 401)
  console.log('PASS: 重置弹窗关闭清除，受限页面保留原地址并阻止建房，校验新密码后正常回原页面建房')

  await adminPage.getByRole('tab', {name: '房间', exact: true}).click()
  await row(adminPage, roomCode).getByRole('cell', {name: account.username, exact: true}).waitFor()
  await row(adminPage, roomCode).getByRole('button', {name: `结束房间 ${roomCode}`, exact: true}).click()
  await adminPage.getByText(`房间 ${roomCode} 已结束`, {exact: true}).waitFor()
  await row(adminPage, roomCode).waitFor({state: 'detached'})
  await normalPage.getByText('管理员已结束这个房间', {exact: true}).waitFor()

  await visitorPage.goto(`${baseUrl}/admin`)
  await visitorPage.waitForURL(`${baseUrl}/`)
  assert.equal((await visitorContext.request.post(`${baseUrl}/api/login`, {data: {username: account.username, password: newPassword}})).status(), 200)
  await visitorPage.goto(`${baseUrl}/admin`)
  await visitorPage.waitForURL(`${baseUrl}/`)
  console.log('PASS: 后台房间列表与结束通知，访客和普通账号不能进入后台，新密码可正常登录')
} finally {
  await browser.close()
}
