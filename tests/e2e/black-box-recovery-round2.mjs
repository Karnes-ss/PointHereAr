import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {roomSocket} from '../helpers/socket.mjs'

const base = process.env.BASE_URL || 'http://127.0.0.1:5173'
const output = process.env.TEST_EVIDENCE_DIR || 'test-results/black-box-recovery-round2'
await mkdir(output, {recursive: true})
const browser = await launchBrowser({headless: true})
after(() => browser.close())
const nextPassword = 'NextBrowserPassword2026!'
async function scenario(t) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}})
  const user = await signInContext(context, base), page = await context.newPage(), errors = []
  page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message))
  t.after(async () => {
    try { await page.screenshot({path: `${output}/${t.name.split(':')[0].replaceAll('/', '-')}.png`, fullPage: true}) }
    finally { await context.close() }
    assert.deepEqual(errors, [])
  })
  await page.goto(`${base}/account`)
  await page.getByText(user.username, {exact: true}).waitFor()
  return {page, context, user}
}
async function passwordForm(page, currentPassword) {
  await page.getByLabel('Current password', {exact: true}).fill(currentPassword)
  await page.getByLabel('New password', {exact: true}).fill(nextPassword)
  await page.getByLabel('Confirm new password', {exact: true}).fill(nextPassword)
}
async function deleteForm(page, password) {
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByRole('checkbox', {name: 'I understand this can’t be undone'}).check()
}
async function signIn(page, user, password) {
  await page.goto(`${base}/login`)
  await page.getByLabel('Username', {exact: true}).fill(user.username)
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await page.waitForURL(`${base}/`)
  await page.getByRole('link', {name: user.username, exact: true}).waitFor()
}
async function api(path, body, cookie) {
  const response = await fetch(`${base}${path}`, {method: 'POST', headers: {
    'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {}),
  }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000)})
  return {status: response.status, data: await response.json()}
}

for (const action of ['password', 'delete']) for (const failure of ['network', 'html']) {
  test(`BR01/${action}/${failure}: uncommitted request failure keeps fields and allows retry`, {timeout: 30000}, async t => {
    const {page, context, user} = await scenario(t)
    const label = action === 'password' ? 'Change password' : 'Delete account'
    if (action === 'password') await passwordForm(page, user.password)
    else await deleteForm(page, user.password)
    await page.route(`**/api/account/${action}`, route => failure === 'network'
      ? route.abort('internetdisconnected') : route.fulfill({status: 502, contentType: 'text/html', body: 'Bad gateway'}), {times: 1})
    await page.getByRole('button', {name: label, exact: true}).click()
    await page.getByRole('alert').getByText(failure === 'network' ? /Can’t reach the network/ : /Something went wrong on the server/).waitFor()
    assert.equal(await page.getByRole('button', {name: label, exact: true}).isEnabled(), true)
    assert.equal(await page.getByLabel(action === 'password' ? 'Current password' : 'Password', {exact: true}).inputValue(), user.password)
    assert.equal((await (await context.request.get(`${base}/api/me`)).json()).user.username, user.username)
    await page.getByRole('button', {name: label, exact: true}).click()
    if (action === 'password') {
      await page.getByRole('status').getByText('Password changed. Other devices have been signed out', {exact: true}).waitFor()
      for (const field of ['Current password', 'New password', 'Confirm new password']) assert.equal(await page.getByLabel(field, {exact: true}).inputValue(), '')
      assert.equal((await api('/api/login', {username: user.username, password: nextPassword})).status, 200)
    } else {
      await page.waitForURL(`${base}/`)
      assert.equal((await api('/api/login', user)).status, 401)
    }
  })
}

for (const action of ['password', 'delete']) test(`BR02/${action}: committed write with lost response can be recovered through navigation`, {timeout: 30000}, async t => {
  const {page, user} = await scenario(t)
  if (action === 'password') await passwordForm(page, user.password)
  else await deleteForm(page, user.password)
  let committed
  await page.route(`**/api/account/${action}`, async route => {
    // Independent client commits without installing the returned cookie in this browser.
    committed = await api(`/api/account/${action}`, route.request().postDataJSON(), route.request().headers().cookie)
    await route.abort('connectionreset')
  }, {times: 1})
  await page.getByRole('button', {name: action === 'password' ? 'Change password' : 'Delete account', exact: true}).click()
  await page.getByRole('alert').getByText(/Can’t reach the network/).waitFor()
  assert.equal(committed.status, 200)
  assert.equal((await api('/api/login', user)).status, 401)
  await page.reload(); await page.waitForURL(url => url.pathname === '/login')
  if (action === 'password') await signIn(page, user, nextPassword)
  else {
    await page.goto(base)
    await page.getByRole('link', {name: 'Sign in', exact: true}).waitFor()
    assert.equal((await api('/api/register', user)).status, 201, 'Deletion really committed; the old name is reusable')
  }
})

for (const action of ['password', 'delete']) test(`BR03/${action}: pending account write disables both forms and sends only once`, {timeout: 30000}, async t => {
  const {page, user} = await scenario(t)
  await passwordForm(page, user.password); await deleteForm(page, user.password)
  let release, entered, count = 0
  const gate = new Promise(resolve => { release = resolve }), arrived = new Promise(resolve => { entered = resolve })
  await page.route(`**/api/account/${action}`, async route => { count++; entered(); await gate; await route.continue() })
  try {
    await page.getByRole('button', {name: action === 'password' ? 'Change password' : 'Delete account', exact: true}).click()
    await arrived
    for (const label of ['Current password', 'New password', 'Confirm new password', 'Password']) {
      assert.equal(await page.getByLabel(label, {exact: true}).isDisabled(), true)
    }
    for (const label of action === 'password' ? ['Changing…', 'Delete account'] : ['Change password', 'Deleting…']) {
      assert.equal(await page.getByRole('button', {name: label, exact: true}).isDisabled(), true)
    }
    await page.keyboard.press('Enter')
  } finally { release() }
  if (action === 'password') await page.getByRole('status').getByText(/Password changed/).waitFor()
  else await page.waitForURL(`${base}/`)
  assert.equal(count, 1)
})

for (const [label, payload] of [['null', null], ['empty', {}], ['bad-room', {room: '//outside', camera: 'open'}], ['bad-role', {room: 'ABC234', camera: 'unknown'}]]) {
  test(`BR04/${label}: malformed successful lookup remains on form and valid retry works`, {timeout: 30000}, async t => {
    const {page, context} = await scenario(t)
    const cookie = (await context.cookies()).filter(c => c.name === 'ph_session').map(c => `${c.name}=${c.value}`).join('; ')
    const phone = roomSocket(base.replace(/^http/, 'ws'), 'role=phone', cookie), info = await phone.take('joined')
    t.after(async () => { await api(`/api/rooms/${info.room}/end`, {}, cookie); await phone.close() })
    await page.route('**/api/rooms/*/lookup', route => route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(payload)}), {times: 1})
    await page.goto(`${base}/join?room=ABC234`)
    await page.getByRole('alert').getByText('Couldn’t check the room. Please try again', {exact: true}).waitFor()
    assert.equal(new URL(page.url()).pathname, '/join')
    assert.equal(await page.getByRole('button', {name: 'Share my camera', exact: true}).count(), 0)
    assert.equal(await page.getByLabel('Room code', {exact: true}).isEnabled(), true)
    await page.getByLabel('Room code', {exact: true}).fill(info.room.toLowerCase())
    await page.getByRole('button', {name: 'Join', exact: true}).click()
    await page.getByRole('heading', {name: `Room ${info.room} already has a camera`, exact: true}).waitFor()
    await page.getByRole('button', {name: 'Just watch', exact: true}).waitFor()
  })
}

for (const next of ['https://outside.invalid', '//outside.invalid', '/\\outside.invalid', '/\t/outside.invalid']) {
  test(`BR05/${encodeURIComponent(next)}: real login cannot follow an external redirect`, {timeout: 30000}, async t => {
    const {page, context, user} = await scenario(t)
    await context.clearCookies()
    const external = []
    await page.route('**/*', route => {
      if (route.request().isNavigationRequest() && new URL(route.request().url()).origin !== new URL(base).origin) {
        external.push(route.request().url()); return route.abort()
      }
      return route.continue()
    })
    await page.goto(`${base}/login?next=${encodeURIComponent(next)}`)
    await page.getByLabel('Username', {exact: true}).fill(user.username)
    await page.getByLabel('Password', {exact: true}).fill(user.password)
    await page.getByRole('checkbox').check(); await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    await page.waitForURL(`${base}/`); assert.deepEqual(external, [])
  })
}
