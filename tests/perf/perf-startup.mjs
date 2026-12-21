import test from 'node:test'
import assert from 'node:assert/strict'
import {launchBrowser} from '../helpers/browser.mjs'
import {appProcess} from '../helpers/app-process.mjs'

test('guests can enter the room without external font requests', async t => {
  const base = process.env.BASE_URL || (await appProcess(t)).base
  const browser = await launchBrowser()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const requests = []
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => {
    requests.push(route.request().url())
    return route.abort()
  })
  await page.goto(base + '/expert?room=ABC234', {timeout: 15000})
  const form = page.locator('#guest-name-form')
  await form.waitFor({timeout: 10000})
  assert.ok(await form.getByRole('button', {name: 'Join', exact: true}).isEnabled())
  assert.deepEqual(requests, [])
})
