import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdir} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const base = process.env.BASE_URL || 'http://127.0.0.1:5173'
const output = process.env.TEST_EVIDENCE_DIR || 'test-results/black-box-recovery'
await mkdir(output, {recursive: true})
const browser = await launchBrowser({headless: true})
after(() => browser.close())
const password = 'BrowserTest2026'
const username = () => `u${randomBytes(6).toString('hex')}`
async function scenario(id, action) {
  const context = await browser.newContext({viewport: {width: 1280, height: 900}})
  const page = await context.newPage(), errors = []
  page.setDefaultTimeout(15000)
  page.on('pageerror', e => errors.push(e.message))
  try {
    await page.goto(`${base}/register`, {waitUntil: 'domcontentloaded'})
    await action(page, context)
    assert.deepEqual(errors, [])
    await page.screenshot({path: `${output}/${id}.png`, fullPage: true, timeout: 60000})
  } catch (error) {
    await page.screenshot({path: `${output}/${id}-failure.png`, fullPage: true, timeout: 60000}).catch(() => {})
    throw error
  } finally { await context.close() }
}
async function fill(page, user = username(), secret = password) {
  await page.getByLabel('Username', {exact: true}).fill(user)
  await page.getByLabel('Password', {exact: true}).fill(secret)
  await page.getByLabel('Confirm password', {exact: true}).fill(secret)
  await page.getByRole('checkbox').check()
  return user
}
const submit = page => page.getByRole('button', {name: 'Create account', exact: true}).click()

for (const [id, user, secret, error] of [
  ['BU01', 'abc', password, 'Username must be 4–20 letters or digits'],
  ['BU02', 'a'.repeat(21), password, 'Username must be 4–20 letters or digits'],
  ['BU03', '\u7528\u6237\u6d4b\u8bd5', password, 'Username must be 4–20 letters or digits'],
  ['BU04', username(), 'x'.repeat(7), 'Password must be at least 8 characters'],
  ['BU05', username(), 'x'.repeat(129), 'Password can be at most 128 characters'],
]) test(`${id}: invalid registration input can be corrected and submitted`, () => scenario(id, async page => {
  await fill(page, user, secret); await submit(page)
  await page.getByRole('alert').getByText(error, {exact: true}).waitFor()
  const valid = await fill(page)
  await submit(page); await page.waitForURL(`${base}/`)
  await page.getByRole('link', {name: valid, exact: true}).waitFor()
}))

for (const [id, length] of [['BU06', 8], ['BU07', 128]]) test(`${id}: accepted password boundary completes signup, logout and login`, () => scenario(id, async page => {
  const secret = 'x'.repeat(length), user = await fill(page, username(), secret)
  await submit(page); await page.waitForURL(`${base}/`)
  await page.getByRole('button', {name: 'Sign out', exact: true}).click()
  await page.getByRole('link', {name: 'Sign in', exact: true}).click()
  await page.getByLabel('Username', {exact: true}).fill(user.toUpperCase())
  await page.getByLabel('Password', {exact: true}).fill(secret)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await page.waitForURL(`${base}/`)
  await page.getByRole('link', {name: user, exact: true}).waitFor()
}))

test('BU08: terms/privacy open without losing registration fields; password visibility toggles', () => scenario('BU08', async (page, context) => {
  const user = await fill(page)
  for (const [label, path] of [['Terms of Service', '/terms'], ['Privacy Policy', '/privacy']]) {
    const opened = context.waitForEvent('page')
    await page.getByRole('link', {name: label, exact: true}).click()
    const tab = await opened
    await tab.waitForURL(`${base}${path}`)
    await tab.getByRole('heading', {level: 1}).waitFor()
    await tab.close()
    assert.equal(await page.getByLabel('Username', {exact: true}).inputValue(), user)
  }
  await page.getByRole('button', {name: 'Show password', exact: true}).click()
  assert.equal(await page.getByLabel('Password', {exact: true}).getAttribute('type'), 'text')
  await page.getByRole('button', {name: 'Hide password', exact: true}).click()
  assert.equal(await page.getByLabel('Password', {exact: true}).getAttribute('type'), 'password')
  await submit(page); await page.waitForURL(`${base}/`)
}))

for (const [id, mode, message] of [['BU09', 'offline', /Can’t reach the network/], ['BU10', 'bad-json', /Something went wrong on the server/]]) {
  test(`${id}: failed HTTP response leaves form recoverable`, () => scenario(id, async page => {
    await fill(page)
    await page.route('**/api/register', route => mode === 'offline' ? route.abort('internetdisconnected') : route.fulfill({status: 502, contentType: 'text/html', body: 'Bad gateway'}))
    await submit(page); await page.getByRole('alert').getByText(message).waitFor()
    assert.equal(await page.getByRole('button', {name: 'Create account', exact: true}).isEnabled(), true)
    await page.unroute('**/api/register')
    await submit(page); await page.waitForURL(`${base}/`)
  }))
}

test('BU11: pending signup disables resubmission and sends one request', () => scenario('BU11', async page => {
  await fill(page)
  let requests = 0, release, arrived
  const gate = new Promise(resolve => { release = resolve })
  const entered = new Promise(resolve => { arrived = resolve })
  await page.route('**/api/register', async route => { requests++; arrived(); await gate; await route.continue() })
  try {
    await submit(page); await entered
    assert.equal(await page.getByRole('button', {name: 'Creating account…', exact: true}).isDisabled(), true)
    await page.getByLabel('Confirm password', {exact: true}).press('Enter')
  } finally { release() }
  await page.waitForURL(`${base}/`)
  assert.equal(requests, 1)
}))

test('BU12: local invitation cannot falsely report a shareable link', () => scenario('BU12', async page => {
  await fill(page); await submit(page); await page.waitForURL(`${base}/`)
  await page.locator('#home-hero').getByRole('link', {name: 'Create room', exact: true}).click()
  await page.getByRole('link', {name: 'Watch & annotate', exact: true}).click()
  await page.locator('#invite-info').waitFor({state: 'visible'})
  await page.getByRole('button', {name: 'Copy link', exact: true}).click()
  await page.getByText(/No address a phone can open yet/).first().waitFor()
  assert.equal(await page.getByText('Link copied', {exact: true}).count(), 0)
}))

test('BU13: empty, short and illegal room codes fail before navigation', () => scenario('BU13', async page => {
  await page.goto(`${base}/login`, {waitUntil: 'domcontentloaded'})
  await page.getByRole('button', {name: 'Join with a room code', exact: true}).click()
  for (const code of ['', 'ABCDE', 'ABC!23', '\u4e2d\u6587\u623f\u95f4\u53f7\u7801']) {
    await page.getByLabel('Room code', {exact: true}).fill(code)
    await page.getByRole('button', {name: 'Join room', exact: true}).click()
    await page.getByRole('alert').getByText('A room code is 6 letters or digits. Please check it', {exact: true}).waitFor()
    assert.equal(new URL(page.url()).pathname, '/login')
  }
}))

test('BU14: cancel room ending preserves it; confirm invalidates invitation', () => scenario('BU14', async (page, context) => {
  await fill(page); await submit(page); await page.waitForURL(`${base}/`)
  await page.locator('#home-hero').getByRole('link', {name: 'Create room', exact: true}).click()
  await page.getByRole('link', {name: 'Watch & annotate', exact: true}).click()
  await page.locator('#invite-info').waitFor({state: 'visible'})
  const code = (await page.locator('#invite-code').innerText()).trim()
  const end = page.getByRole('button', {name: `End room ${code}`, exact: true})
  page.once('dialog', dialog => dialog.dismiss())
  await end.click()
  const list = await (await context.request.get(`${base}/api/rooms/mine`)).json()
  assert.ok(list.rooms.some(room => room.code === code))
  page.once('dialog', dialog => dialog.accept())
  const response = page.waitForResponse(r => r.url().endsWith(`/api/rooms/${code}/end`) && r.request().method() === 'POST')
  await end.click(); assert.equal((await response).status(), 200)
  await end.waitFor({state: 'detached'})
  const visitor = await browser.newContext()
  try {
    const tab = await visitor.newPage()
    await openViewer(tab, `${base}/expert?room=${code}`)
    await tab.getByRole('heading', {name: 'Room no longer available', exact: true}).waitFor()
  } finally { await visitor.close() }
  // Ending the current room must not leave its invitation presented as active.
  await page.locator('#invite-info').filter({hasText: code}).waitFor({state: 'hidden', timeout: 5000})
}))
