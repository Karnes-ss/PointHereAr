import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {launchBrowser} from '../helpers/browser.mjs'
import {signInContext} from '../helpers/account.mjs'
import {openViewer} from '../helpers/viewer.mjs'

const base = process.env.BASE_URL || 'http://127.0.0.1:5173'
const output = process.env.TEST_EVIDENCE_DIR || 'test-results/integration-browser'
await mkdir(output, {recursive: true})
async function session(t) {
  const browser = await launchBrowser({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']})
  const errors = []
  let viewer
  t.after(async () => {
    try { await viewer?.screenshot({path: `${output}/${t.name.split(':')[0]}.png`}) }
    finally { await browser.close() }
    assert.deepEqual(errors, [])
  })
  async function context() {
    const ctx = await browser.newContext({permissions: ['camera', 'microphone']})
    await ctx.route('https://cdn.jsdelivr.net/npm/@8thwall/**', route => route.fulfill({contentType: 'text/javascript', body: 'window.XR8 = {}'}))
    await ctx.addInitScript(() => {
      window.__sent = []; window.__received = []; window.__held = []
      window.WebSocket = new Proxy(WebSocket, {construct(Target, args) {
        const ws = new Target(...args)
        if (new URL(ws.url).pathname === '/ws') {
          window.__socket = ws
          const native = ws.send.bind(ws)
          window.__send = message => native(JSON.stringify(message))
          ws.send = data => {
            const msg = JSON.parse(data); window.__sent.push(msg)
            if (window.__hold === msg.type) window.__held.push(msg)
            else native(data)
          }
          ws.addEventListener('message', e => window.__received.push(JSON.parse(e.data)))
        }
        return ws
      }})
    })
    ctx.on('page', p => { p.setDefaultTimeout(15000); p.on('pageerror', e => errors.push(e.message)) })
    return ctx
  }
  const pc = await context(), ac = await context()
  await signInContext(pc, base)
  const phone = await pc.newPage(); viewer = await ac.newPage()
  await phone.goto(`${base}/phone?simulate=1`)
  await phone.getByRole('button', {name: 'Desktop simulation', exact: true}).click()
  await phone.waitForFunction(() => /^[A-Z2-9]{6}$/.test(document.querySelector('#room-code').textContent))
  const room = (await phone.locator('#room-code').innerText()).trim()
  await send(phone, {type: 'join-policy', askEach: true})
  async function join(page) {
    await openViewer(page, `${base}/expert?room=${room}`)
    await phone.getByRole('button', {name: 'Allow sharing', exact: true}).click()
    await page.waitForFunction(() => document.querySelector('#live-video').videoWidth > 0)
  }
  await join(viewer)
  return {phone, viewer, join, context, errors}
}
async function freeze(page) {
  await page.getByRole('button', {name: 'Freeze', exact: true}).click()
  await page.getByText('Frozen · Tap where you want to point', {exact: true}).waitFor()
  return page.evaluate(() => window.__received.filter(m => m.type === 'frozen-frame').at(-1))
}
async function send(page, msg) { await page.evaluate(msg => window.__send(msg), msg) }
async function delivered(page, type, id) {
  await page.waitForFunction(({type, id}) => window.__received.some(m => m.type === type && m.id === id), {type, id})
}

test('N01-frame: delayed old frame cannot overwrite a later freeze', {timeout: 45000}, async t => {
  const {phone, viewer} = await session(t)
  await phone.evaluate(() => { window.__hold = 'frozen-frame' })
  await viewer.getByRole('button', {name: 'Freeze', exact: true}).click()
  await phone.waitForFunction(() => window.__held.length === 1)
  const old = await phone.evaluate(() => window.__held[0])
  await viewer.getByRole('button', {name: 'Back to live', exact: true}).click()
  await phone.evaluate(() => { window.__hold = null })
  const current = await freeze(viewer)
  assert.notEqual(current.id, old.id)
  const before = await viewer.locator('#freeze-image').getAttribute('src')
  await send(phone, {...old, image: 'data:image/jpeg;base64,b2xk', arrows: [{id: 'stale', x: 0.1, y: 0.1}]})
  await delivered(viewer, 'frozen-frame', old.id)
  assert.equal(await viewer.locator('#freeze-image').getAttribute('src'), before)
  assert.equal(await viewer.locator('#freeze-stage').isVisible(), true)
  assert.doesNotMatch(await viewer.locator('#annotation-overlay').getAttribute('data-arrows'), /stale/)
})

test('N01-result: delayed old success must not cancel a newer frozen frame', {timeout: 45000}, async t => {
  const {phone, viewer} = await session(t)
  const old = await freeze(viewer)
  await phone.evaluate(() => { window.__hold = 'annotation-result' })
  await viewer.locator('#annotation-overlay').click({position: {x: 120, y: 150}})
  await phone.waitForFunction(() => window.__held.length === 1)
  const result = await phone.evaluate(() => window.__held[0])
  assert.equal(result.id, old.id)
  await viewer.getByRole('button', {name: 'Back to live', exact: true}).click()
  const current = await freeze(viewer)
  assert.notEqual(current.id, old.id)
  await send(phone, result)
  await delivered(viewer, 'annotation-result', old.id)
  await viewer.screenshot({path: `${output}/N01-result-observed.png`})
  assert.equal(await viewer.locator('#freeze-stage').isVisible(), true, 'Late annotation success must not return the new freeze to live')
})

test('N01-handover: old author cannot annotate after lock moves; undo remains author-specific', {timeout: 60000}, async t => {
  const {phone, viewer: a, join, context} = await session(t)
  const bc = await context(), b = await bc.newPage(); await join(b)
  const old = await freeze(a)
  await a.locator('#annotation-overlay').click({position: {x: 120, y: 150}})
  await delivered(a, 'annotation-result', old.id)
  const next = await freeze(b)
  assert.equal(next.arrows.length, 1)
  await send(a, {type: 'annotate', id: old.id, x: 0.8, y: 0.8})
  await b.locator('#annotation-overlay').click({position: {x: 220, y: 250}})
  await delivered(b, 'annotation-result', next.id)
  const again = await freeze(b)
  assert.equal(again.arrows.length, 2)
  await b.getByRole('button', {name: 'Back to live', exact: true}).click()
  await a.locator('#undo-expert').click()
  await a.getByText('Undone (1 left)', {exact: true}).waitFor()
  const remaining = await freeze(b)
  assert.equal(remaining.arrows.length, 1)
  assert.notEqual(remaining.arrows[0].id, next.arrows[0].id)
})

test('N08-browser: malformed points return errors, valid annotation still works', {timeout: 45000}, async t => {
  const {viewer} = await session(t), frame = await freeze(viewer)
  const invalid = [
    {type: 'annotate', x: -0.1, y: 0.5}, {type: 'annotate', x: 1.1, y: 0.5},
    {type: 'annotate', x: 'NaN', y: 0.5},
    {type: 'draw-stroke', points: [null, [0.2, 0.3]]}, {type: 'draw-stroke', points: [[0.1, 0.2], [1.1, 0.3]]},
  ]
  for (const payload of invalid) {
    await viewer.evaluate(() => { window.__received = [] })
    await send(viewer, {...payload, id: frame.id})
    await delivered(viewer, 'annotation-result', frame.id)
    const result = await viewer.evaluate(() => window.__received.find(m => m.type === 'annotation-result'))
    assert.equal(result.ok, false)
    assert.equal(await viewer.locator('#freeze-stage').isVisible(), true)
  }
  await viewer.evaluate(() => { window.__received = [] })
  await send(viewer, {type: 'annotate', id: frame.id, x: 0.5, y: 0.5})
  await delivered(viewer, 'annotation-result', frame.id)
  const result = await viewer.evaluate(() => window.__received.find(m => m.type === 'annotation-result'))
  assert.equal(result.ok, true); assert.equal(result.count, 1)
})

test('N10-browser: real idle lock timeout returns frozen browser to live and permits refreeze', {timeout: 110000}, async t => {
  const {phone, viewer} = await session(t)
  await freeze(viewer)
  const started = Date.now()
  await viewer.waitForFunction(() => window.__received.filter(m => m.type === 'annotation-lock').at(-1)?.holder === null, null, {timeout: 95000})
  const elapsed = Date.now() - started
  console.log('real browser lock expiry milliseconds:', elapsed)
  assert.ok(elapsed >= 59000 && elapsed <= 92000)
  assert.equal(await viewer.locator('#freeze-stage').isVisible(), false)
  await viewer.getByText('Annotating ended. Freeze again when needed', {exact: true}).waitFor()
  await phone.waitForFunction(() => window.__received.some(m => m.type === 'release-annotation'))
  await freeze(viewer)
  assert.equal(await viewer.locator('#freeze-stage').isVisible(), true)
})

