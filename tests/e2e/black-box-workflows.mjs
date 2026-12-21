import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdir} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'
import {roomSocket} from '../helpers/socket.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const base = process.env.BASE_URL
if (!base || !process.env.DATABASE_FILE) throw new Error('Use npm test -- --prod --only=black-box-workflows (isolated database required)')
const fresh = () => `w${randomBytes(6).toString('hex')}`
const password = 'WorkflowPassword2026'
async function api(path, body, cookie, method = 'POST') {
  const r = await fetch(`${base}${path}`, {method, headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})}, ...(method === 'GET' ? {} : {body: JSON.stringify(body)})})
  return {status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0]}
}
async function account() {
  const username = fresh(), r = await api('/api/register', {username, password})
  assert.equal(r.status, 201); return {...r, username}
}
// Administrator is provisioned through the supported CLI, not a business-module import.
const adminName = fresh()
const setup = spawnSync(process.execPath, ['scripts/create-admin.mjs', adminName], {env: process.env, input: `${password}\n${password}\n`, encoding: 'utf8'})
assert.equal(setup.status, 0, setup.stderr)
const admin = await api('/api/login', {username: adminName, password})
assert.equal(admin.status, 200)
const browser = await launchBrowser({headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']})
after(() => browser.close())
const output = process.env.TEST_EVIDENCE_DIR || 'test-results/black-box-workflows'
await mkdir(output, {recursive: true})
async function ui(id, action, options = {}) {
  const context = await browser.newContext(options), page = await context.newPage(), errors = []
  page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
  try {
    await action(page, context)
    assert.deepEqual(errors, [])
    await page.screenshot({path: `${output}/${id}.png`, fullPage: true, timeout: 60000})
  } catch (e) {
    await page.screenshot({path: `${output}/${id}-failure.png`, fullPage: true, timeout: 60000}).catch(() => {})
    throw e
  } finally { await context.close() }
}
async function signIn(page, username, secret = password, next = '/') {
  await page.goto(`${base}/login?next=${encodeURIComponent(next)}`, {waitUntil: 'domcontentloaded'})
  await page.getByLabel('Username', {exact: true}).fill(username)
  await page.getByLabel('Password', {exact: true}).fill(secret)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await page.waitForURL(url => url.pathname !== '/login')
}

test('BW01: repeated reset invalidates the first password while its old dialog is open', () => ui('BW01', async page => {
  const user = await account()
  await signIn(page, adminName, password, '/admin')
  await page.getByRole('button', {name: `Reset password ${user.username}`, exact: true}).click()
  const dialog = page.getByRole('dialog')
  const shown = dialog.getByLabel('Temporary password', {exact: true})
  await shown.waitFor(); const first = (await shown.innerText()).trim()
  const second = await api(`/api/admin/users/${user.username}/reset-password`, {}, admin.cookie)
  assert.equal(second.status, 200)
  assert.notEqual(second.data.temporaryPassword, first)
  assert.equal((await api('/api/login', {username: user.username, password: first})).status, 401)
  const signed = await api('/api/login', {username: user.username, password: second.data.temporaryPassword})
  assert.equal(signed.status, 200); assert.equal(signed.data.mustChangePassword, true)
  assert.equal((await api('/api/me', undefined, user.cookie, 'GET')).data.user, null)
  await dialog.getByRole('button', {name: 'Close', exact: true}).click()
  await dialog.waitFor({state: 'detached'})
  assert.equal((await page.locator('body').innerText()).includes(first), false)
}))

test('BW02: resetting again revokes an already issued restricted session', async () => {
  const user = await account()
  const first = await api(`/api/admin/users/${user.username}/reset-password`, {}, admin.cookie)
  const limited = await api('/api/login', {username: user.username, password: first.data.temporaryPassword})
  assert.equal(limited.status, 200)
  const second = await api(`/api/admin/users/${user.username}/reset-password`, {}, admin.cookie)
  assert.equal((await api('/api/password', {newPassword: 'StaleAttempt2026'}, limited.cookie)).status, 401)
  assert.equal((await api('/api/login', {username: user.username, password: second.data.temporaryPassword})).status, 200)
})

test('BW03: disabling then enabling never resurrects old sessions', async () => {
  const user = await account()
  assert.equal((await api(`/api/admin/users/${user.username}/disable`, {}, admin.cookie)).status, 200)
  assert.equal((await api('/api/login', {username: user.username, password})).status, 403)
  assert.equal((await api('/api/me', undefined, user.cookie, 'GET')).data.user, null)
  assert.equal((await api(`/api/admin/users/${user.username}/enable`, {}, admin.cookie)).status, 200)
  assert.equal((await api('/api/me', undefined, user.cookie, 'GET')).data.user, null)
  assert.equal((await api('/api/login', {username: user.username, password})).status, 200)
})

test('BW04: account deletion ends owned rooms but preserves a room the account joined', async () => {
  const deleted = await account(), other = await account(), peers = [], codes = []
  const connect = (query, cookie) => { const p = roomSocket(base.replace(/^http/, 'ws'), query, cookie); peers.push(p); return p }
  try {
    const own = connect('role=phone', deleted.cookie), ownInfo = await own.take('joined'); codes.push([ownInfo.room, deleted.cookie])
    const phone = connect('role=phone', other.cookie), room = await phone.take('joined'); codes.push([room.room, other.cookie])
    const viewer = connect(`role=expert&room=${room.room}`, deleted.cookie), info = await viewer.take('joined')
    await phone.take('join-request'); phone.send({type: 'approve', participantId: info.participantId})
    await viewer.take('approved'); await phone.take('approved')
    assert.equal((await api('/api/account/delete', {password}, deleted.cookie)).status, 200)
    assert.equal((await own.take('ended')).code, 'ACCOUNT_DELETED')
    assert.equal((await api('/api/me', undefined, deleted.cookie, 'GET')).data.user, null)
    const list = await api('/api/rooms/mine', undefined, other.cookie, 'GET')
    assert.ok(list.data.rooms.some(r => r.code === room.room))
    const newcomer = connect(`role=expert&room=${room.room}`)
    assert.equal((await newcomer.take('joined')).room, room.room)
    // Requirement promises preservation of the other room, not deleted-user media policy.
  } finally {
    for (const [code, cookie] of codes) await api(`/api/rooms/${code}/end`, {}, cookie)
    await Promise.all(peers.map(p => p.close()))
  }
})

test('BW05: committed registration with lost response can recover through sign-in', () => ui('BW05', async page => {
  const username = fresh()
  await page.goto(`${base}/register`, {waitUntil: 'domcontentloaded'})
  await page.getByLabel('Username', {exact: true}).fill(username)
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByLabel('Confirm password', {exact: true}).fill(password)
  await page.getByRole('checkbox').check()
  await page.route('**/api/register', async route => {
    // Send through a separate HTTP client: commit on server without installing its cookie in the browser.
    const r = await api('/api/register', route.request().postDataJSON())
    assert.equal(r.status, 201)
    await route.abort('connectionreset')
  }, {times: 1})
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await page.getByRole('alert').getByText(/Can’t reach the network/).waitFor()
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await page.getByRole('alert').getByText('That username is taken', {exact: true}).waitFor()
  await signIn(page, username)
  await page.waitForURL(`${base}/`)
  await page.getByRole('link', {name: username, exact: true}).waitFor()
}))

test('BW06: stale room list handles another client ending the room', () => ui('BW06', async page => {
  const user = await account()
  await signIn(page, user.username, password, '/expert?create=1')
  await page.locator('#invite-info').waitFor({state: 'visible'})
  const code = (await page.locator('#invite-code').innerText()).trim()
  // Hold the confirmation dialog while the public endpoint ends the room elsewhere.
  let opened
  const ready = new Promise(resolve => { opened = resolve })
  page.once('dialog', opened)
  const clicking = page.getByRole('button', {name: `End room ${code}`, exact: true}).click()
  const dialog = await ready
  try {
    assert.equal((await api(`/api/rooms/${code}/end`, {}, user.cookie)).status, 200)
  } finally { await dialog.accept() }
  await clicking
  await page.getByText('Room not found. It may have ended', {exact: true}).waitFor()
  await page.getByRole('button', {name: `End room ${code}`, exact: true}).waitFor({state: 'detached'})
}))

test('BW07: clearing annotations empties undo history and a new annotation still works', () => ui('BW07', async (phone, context) => {
  const user = await account()
  await signIn(phone, user.username, password, '/phone.html?simulate=1')
  await context.route('https://cdn.jsdelivr.net/npm/@8thwall/**', r => r.fulfill({contentType: 'text/javascript', body: 'window.XR8 = {}'}))
  await phone.goto(`${base}/phone.html?simulate=1`, {waitUntil: 'domcontentloaded'})
  await phone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  const code = (await phone.locator('#room-code').innerText()).trim()
  const guest = await browser.newContext({permissions: ['microphone', 'camera']})
  try {
    const viewer = await guest.newPage(); viewer.setDefaultTimeout(15000)
    await openViewer(viewer, `${base}/expert?room=${code}`)
    await phone.getByRole('button', {name: 'Allow sharing', exact: true}).click()
    await viewer.getByText('You’re connected. Click “Freeze” to point at something', {exact: true}).waitFor()
    await viewer.getByRole('button', {name: 'Undo', exact: true}).click()
    await viewer.getByText('Nothing to undo', {exact: true}).waitFor()
    async function mark() {
      await viewer.getByRole('button', {name: 'Freeze', exact: true}).click()
      await viewer.getByText('Frozen · Tap where you want to point', {exact: true}).waitFor()
      await viewer.locator('#annotation-overlay').click({position: {x: 100, y: 100}})
      await viewer.getByText(/\(1 total\)/).waitFor()
    }
    await mark()
    await phone.getByRole('button', {name: 'Clear all', exact: true}).click()
    await phone.getByText('Annotations cleared', {exact: true}).waitFor()
    await viewer.getByRole('button', {name: 'Undo', exact: true}).click()
    await viewer.getByText('Nothing to undo', {exact: true}).waitFor()
    await mark()
    await viewer.getByRole('button', {name: 'Undo', exact: true}).click()
    await viewer.getByText(/Undone \(0 left\)/).waitFor()
  } finally { await guest.close() }
}, {permissions: ['camera', 'microphone']}))
