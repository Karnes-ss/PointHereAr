import assert from 'node:assert/strict'
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {launchBrowser} from './helpers/browser.mjs'

// Public UI only: no account API fixtures, internal imports, or injected app state.
const baseUrl = process.env.BASE_URL || 'http://127.0.0.1:5173'
const output = resolve(process.env.TEST_EVIDENCE_DIR || 'test-results/black-box-ui')
await mkdir(output, {recursive: true})
const browser = await launchBrowser({headless: true})
const context = await browser.newContext({viewport: {width: 1365, height: 900}})
const guest = await browser.newContext({viewport: {width: 390, height: 844}})
const page = await context.newPage()
const visitor = await guest.newPage()
context.setDefaultTimeout(15000)
guest.setDefaultTimeout(15000)
const username = `bb${Date.now().toString(36)}`
const password = 'UiAudit2026test'
const results = []
const errors = []
for (const tab of [page, visitor]) tab.on('pageerror', error => errors.push(error.message))
const goto = (tab, path) => tab.goto(`${baseUrl}${path}`, {waitUntil: 'domcontentloaded'})
async function check(id, title, tab, action) {
  const startedAt = new Date().toISOString()
  try {
    await action()
    await tab.screenshot({path: join(output, `${id}.png`), fullPage: true, timeout: 60000})
    results.push({id, title, status: 'PASS', startedAt, finishedAt: new Date().toISOString(), url: tab.url(), screenshot: `${id}.png`})
    console.log(`PASS ${id}: ${title}`)
  } catch (error) {
    await tab.screenshot({path: join(output, `${id}-failure.png`), fullPage: true}).catch(() => {})
    results.push({id, title, status: 'FAIL', startedAt, finishedAt: new Date().toISOString(), url: tab.url(), error: error.message, visibleText: await tab.locator('body').innerText().catch(() => '')})
    throw error
  }
}
try {
  await check('BB01', '未登录首页展示相机和建房入口', page, async () => {
    await goto(page, '/')
    await page.locator('#home-hero').getByRole('link', {name: 'Share my camera', exact: true}).waitFor()
    await page.locator('#home-hero').getByRole('link', {name: 'Create room', exact: true}).waitFor()
    await page.getByRole('link', {name: 'Sign in', exact: true}).waitFor()
  })
  await check('BB02', '未登录建房跳转登录并保留返回地址', page, async () => {
    await page.locator('#home-hero').getByRole('link', {name: 'Create room', exact: true}).click()
    await page.getByRole('link', {name: 'Watch & annotate', exact: true}).click()
    await page.waitForURL(/\/login\?next=/)
    assert.match(new URL(page.url()).searchParams.get('next'), /expert/)
  })
  await check('BB03', '空登录表单给出必填提示', page, async () => {
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    await page.getByText('Enter your username and password', {exact: true}).waitFor()
  })
  await check('BB04', '注册拒绝不一致的两次密码', page, async () => {
    await goto(page, '/register')
    await page.getByLabel('Username', {exact: true}).fill(username)
    await page.getByLabel('Password', {exact: true}).fill(password)
    await page.getByLabel('Confirm password', {exact: true}).fill('Different2026')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', {name: 'Create account', exact: true}).click()
    await page.getByText('The two passwords don’t match', {exact: true}).waitFor()
  })
  await check('BB05', '注册要求接受条款', page, async () => {
    await page.getByLabel('Confirm password', {exact: true}).fill(password)
    await page.getByRole('checkbox').press('Space')
    assert.equal(await page.getByRole('checkbox').isChecked(), false)
    await page.getByRole('button', {name: 'Create account', exact: true}).click()
    await page.getByText(/Please read and accept/).waitFor()
  })
  await check('BB06', '通过注册表单创建账号并登录', page, async () => {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', {name: 'Create account', exact: true}).click()
    await page.waitForURL(`${baseUrl}/`)
    await page.getByRole('link', {name: username, exact: true}).waitFor()
  })
  await check('BB07', '退出后恢复未登录导航', page, async () => {
    await page.getByRole('button', {name: 'Sign out', exact: true}).click()
    await page.getByRole('link', {name: 'Sign in', exact: true}).waitFor()
    assert.equal(await page.getByRole('link', {name: username, exact: true}).count(), 0)
  })
  await check('BB08', '错误密码登录失败', page, async () => {
    await goto(page, '/login')
    await page.getByLabel('Username', {exact: true}).fill(username)
    await page.getByLabel('Password', {exact: true}).fill('Wrong2026test')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    await page.getByText('Wrong username or password', {exact: true}).waitFor()
  })
  await check('BB09', '正确密码重新登录', page, async () => {
    await page.getByLabel('Password', {exact: true}).fill(password)
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    await page.waitForURL(`${baseUrl}/`)
    await page.getByRole('link', {name: username, exact: true}).waitFor()
  })
  await check('BB10', '普通账号不能进入管理员后台', page, async () => {
    await goto(page, '/admin')
    await page.waitForURL(`${baseUrl}/`)
    assert.equal(await page.getByRole('link', {name: 'Dashboard', exact: true}).count(), 0)
  })
  let code
  await check('BB11', '登录用户建房显示六位邀请房号', page, async () => {
    await page.locator('#home-hero').getByRole('link', {name: 'Create room', exact: true}).click()
    await page.getByRole('link', {name: 'Watch & annotate', exact: true}).click()
    await page.locator('#invite-info').waitFor({state: 'visible'})
    code = (await page.locator('#invite-code').innerText()).trim()
    assert.match(code, /^[A-Z2-9]{6}$/)
    await page.getByText(/Expires in/).waitFor()
  })
  await check('BB12', '无效房号显示无法加入原因', visitor, async () => {
    await goto(visitor, '/expert?room=ZZZZZZ')
    await visitor.locator('#guest-name-form').getByRole('button', {name: 'Join', exact: true}).click()
    await visitor.getByRole('heading', {name: 'Room no longer available', exact: true}).waitFor()
    await visitor.getByText('This room is no longer available. Create a new room and send the new link', {exact: true}).waitFor()
  })
  await check('BB13', '受邀访客免登录、共享前相机关闭、桌面提示不支持 AR', visitor, async () => {
    await goto(visitor, `/phone?room=${code}`)
    await visitor.locator('#camera-off').getByText('Camera off', {exact: true}).waitFor()
    await visitor.getByText('They see nothing until you allow it', {exact: true}).waitFor()
    await visitor.getByText('This device or browser can’t open the AR camera. Use Safari on iPhone or Chrome on Android', {exact: true}).waitFor()
    assert.match(new URL(visitor.url()).pathname, /^\/phone(?:\.html)?$/)
  })
  await check('BB14', '拒绝共享后观看者收到拒绝提示', page, async () => {
    await visitor.getByRole('button', {name: 'Decline', exact: true}).click()
    await page.getByText(/declined|didn’t agree|did not agree/i).first().waitFor()
  })
  await check('BB15', '390px 首页无横向溢出', visitor, async () => {
    await goto(visitor, '/')
    await visitor.locator('#home-hero').getByRole('link', {name: 'Create room', exact: true}).waitFor()
    assert.ok(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  })
  await check('BB16', '390px 注册表单无横向溢出', visitor, async () => {
    await goto(visitor, '/register')
    await visitor.getByRole('button', {name: 'Create account', exact: true}).waitFor()
    assert.ok(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  })
  await check('BB17', '条款复选框支持鼠标和空格键切换', visitor, async () => {
    const checkbox = visitor.getByRole('checkbox')
    await checkbox.scrollIntoViewIfNeeded()
    const box = await checkbox.boundingBox()
    assert.ok(box)
    await visitor.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    assert.equal(await checkbox.isChecked(), true)
    await visitor.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    assert.equal(await checkbox.isChecked(), false)
    await checkbox.press('Space')
    assert.equal(await checkbox.isChecked(), true)
    await checkbox.press('Space')
    assert.equal(await checkbox.isChecked(), false)
  })
  assert.deepEqual(errors, [], 'Public page flows must not raise uncaught browser exceptions')
} finally {
  await writeFile(join(output, 'black-box-results.json'), JSON.stringify({baseUrl, username, browser: browser.version(), method: 'Playwright headless public UI (not computer use)', results, pageErrors: errors}, null, 2))
  await browser.close()
}
