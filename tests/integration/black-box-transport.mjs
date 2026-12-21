import test from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {randomBytes} from 'node:crypto'
import {registerCookie} from '../helpers/account.mjs'

// Public HTTP only: no server imports, database reads or patched business functions.
const base = process.env.BASE_URL || 'http://127.0.0.1:5173'
const password = 'TransportPassword2026!'
const username = () => `h${randomBytes(7).toString('hex')}`
async function json(path, {method = 'GET', cookie, body, headers = {}} = {}) {
  const response = await fetch(`${base}${path}`, {method, headers: {
    ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...(cookie ? {Cookie: cookie} : {}), ...headers,
  }, ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(5000)})
  return {status: response.status, data: await response.json(), headers: response.headers}
}
function raw(path, chunks, {length, cookie, type = 'application/json'} = {}) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, base), {method: 'POST', headers: {
      ...(type === null ? {} : {'Content-Type': type}), ...(cookie ? {Cookie: cookie} : {}),
      ...(length === undefined ? {} : {'Content-Length': length}),
    }}, res => {
      const body = []
      res.on('data', chunk => body.push(chunk)); res.on('error', reject)
      res.on('end', () => {
        try { resolve({status: res.statusCode, data: JSON.parse(Buffer.concat(body).toString()), headers: res.headers}) }
        catch (error) { reject(error) }
      })
    })
    req.setTimeout(5000, () => req.destroy(new Error('HTTP test timed out')))
    req.on('error', reject)
    chunks.forEach(chunk => req.write(chunk)); req.end()
  })
}

for (const chunked of [false, true]) for (const bytes of [4095, 4096, 4097]) {
  test(`BH01/${chunked ? 'chunked' : 'length'}/${bytes}: JSON byte limit preserves registration atomicity`, {timeout: 15000}, async () => {
    const user = username(), original = JSON.stringify({username: user, password, padding: '\u6c49'})
    const body = Buffer.from(original.slice(0, -2) + 'a'.repeat(bytes - Buffer.byteLength(original)) + '"}')
    assert.equal(body.length, bytes)
    const split = body.indexOf(Buffer.from('\u6c49')) + 1
    const result = await raw('/api/register', [body.subarray(0, split), body.subarray(split, bytes - 1), body.subarray(bytes - 1)],
      chunked ? {} : {length: bytes})
    assert.equal(result.status, bytes <= 4096 ? 201 : 413)
    if (bytes <= 4096) {
      assert.equal(result.data.user.username, user)
      assert.equal((await json('/api/login', {method: 'POST', body: {username: user, password}})).status, 200)
    } else {
      assert.deepEqual(result.data, {error: 'Request too large'})
      assert.equal(result.headers['set-cookie'], undefined)
      assert.equal((await json('/api/register', {method: 'POST', body: {username: user, password}})).status, 201,
        'Oversized registration must not reserve the username')
    }
  })
}

for (const type of [null, 'text/plain', 'application/jsonp']) test(`BH02/${type}: rejected content type does not log out the current session`, async () => {
  const {user, cookie} = await registerCookie(base)
  const rejected = await raw('/api/logout', [Buffer.from('{}')], {type, cookie})
  assert.equal(rejected.status, 415); assert.equal(rejected.headers['set-cookie'], undefined)
  assert.equal((await json('/api/me', {cookie})).data.user.username, user.username)
  const accepted = await raw('/api/logout', [Buffer.from('{}')], {type: 'Application/JSON; charset=utf-8', cookie})
  assert.equal(accepted.status, 200); assert.match(accepted.headers['set-cookie'][0], /Max-Age=0/)
  assert.equal((await json('/api/me', {cookie})).data.user, null)
})

for (const [path, method] of [
  ['/api/register', 'GET'], ['/api/login', 'PUT'], ['/api/logout', 'GET'], ['/api/password', 'PATCH'],
  ['/api/account/password', 'DELETE'], ['/api/account/delete', 'GET'], ['/api/rooms/mine', 'POST'], ['/api/rooms/ABC234/lookup', 'POST'],
]) test(`BH03/${method}${path}: unsupported method cannot mutate account/session state`, async () => {
  const {user, cookie} = await registerCookie(base)
  const result = await json(path, {method, cookie})
  assert.equal(result.status, 405); assert.equal(result.headers.get('set-cookie'), null)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.equal((await json('/api/me', {cookie})).data.user.username, user.username)
  assert.equal((await json('/api/login', {method: 'POST', body: user})).status, 200)
})

test('BH04: fragmented Unicode password survives registration and login without byte corruption', async () => {
  const user = username(), secret = '\u5bc6\u7801😀é\u8fb9\u754c123', body = Buffer.from(JSON.stringify({username: user, password: secret}))
  const result = await raw('/api/register', [...body].map(byte => Buffer.from([byte])))
  assert.equal(result.status, 201)
  assert.equal((await json('/api/login', {method: 'POST', body: {username: user, password: secret}})).status, 200)
  assert.equal((await json('/api/login', {method: 'POST', body: {username: user, password: `${secret} `}})).status, 401)
})

test('BH05: session responses expose only public fields and ignore untrusted HTTPS forwarding', async () => {
  const result = await json('/api/register', {method: 'POST', body: {username: username(), password},
    headers: {'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.9'}})
  assert.equal(result.status, 201)
  assert.deepEqual(Object.keys(result.data).sort(), ['mustChangePassword', 'user'])
  assert.deepEqual(Object.keys(result.data.user).sort(), ['role', 'username'])
  const cookie = result.headers.get('set-cookie')
  assert.match(cookie, /; Path=\//); assert.match(cookie, /; HttpOnly/); assert.match(cookie, /; SameSite=Lax/)
  assert.doesNotMatch(cookie, /; Secure/)
  const me = await json('/api/me', {cookie: cookie.split(';')[0]})
  assert.deepEqual(me.data, result.data); assert.equal(me.headers.get('cache-control'), 'no-store')
  assert.match(me.headers.get('content-type'), /application\/json/)
})

for (const cookie of ['ph_session=%ZZ', 'ph_session=', 'ph_session=forged; role=admin']) test(`BH06/${cookie}: malformed cookies stay anonymous without a server error`, async () => {
  const me = await json('/api/me', {cookie})
  assert.equal(me.status, 200); assert.deepEqual(me.data, {user: null, mustChangePassword: false})
  assert.equal((await json('/api/rooms/mine', {cookie})).status, 401)
  assert.equal((await json('/api/admin/users', {cookie})).status, 403)
  assert.equal((await json('/api/health', {cookie})).status, 200)
})

test('BH07: aborted partial request never commits and the account remains usable', {timeout: 15000}, async () => {
  const {user, cookie} = await registerCookie(base)
  await new Promise((resolve, reject) => {
    const req = request(new URL('/api/account/delete', base), {method: 'POST', headers: {
      'Content-Type': 'application/json', Cookie: cookie, Expect: '100-continue',
    }})
    req.on('continue', () => { req.write('{"password":'); req.destroy() })
    req.on('error', error => { if (error.code !== 'ECONNRESET') reject(error) })
    req.on('close', resolve); req.setTimeout(5000, () => req.destroy(new Error('Continue timed out')))
    req.flushHeaders()
  })
  assert.equal((await json('/api/me', {cookie})).data.user.username, user.username)
  assert.equal((await json('/api/login', {method: 'POST', body: user})).status, 200)
})
