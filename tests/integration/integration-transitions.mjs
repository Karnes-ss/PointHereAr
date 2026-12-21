import test from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {fixture, register, pair, password, barrier} from '../helpers/integration-server.mjs'

// Send headers now, finish the body only after another real HTTP request revokes authorization.
function pendingBody(t, base, path, cookie) {
  let req, resolveReady, rejectReady
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  const result = new Promise((resolve, reject) => {
    req = request(new URL(path, base), {method: 'POST', headers: {
      'Content-Type': 'application/json', Cookie: cookie, Expect: '100-continue',
    }}, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk)); res.on('error', reject)
      res.on('end', () => {
        try { resolve({status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString())}) }
        catch (error) { reject(error) }
      })
    })
    req.on('error', error => { rejectReady(error); reject(error) })
    req.on('continue', () => { req.write('{'); resolveReady() })
    req.setTimeout(10000, () => req.destroy(new Error('Pending body timed out')))
    req.flushHeaders()
  })
  // Attach a handler immediately, including if setup fails before finish().
  result.catch(() => {}); t.after(() => req.destroy())
  return {ready, finish(body) { req.end(JSON.stringify(body).slice(1)); return result }}
}

for (const action of ['password', 'delete', 'end-room']) test(`JT01/${action}: logout while body is pending forbids the late write`, {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f), live = await pair(f, owner.cookie)
  const path = action === 'end-room' ? `/api/rooms/${live.p.room}/end` : `/api/account/${action}`
  const pending = pendingBody(t, f.base, path, owner.cookie); await pending.ready
  assert.equal((await f.api('/api/logout', owner.cookie, {})).status, 200)
  const response = await pending.finish(action === 'password' ? {currentPassword: password, newPassword: 'MustNotCommit2026!'} : {password})
  assert.equal(response.status, 401)
  const login = await f.api('/api/login', null, {username: owner.username, password})
  assert.equal(login.status, 200)
  assert.deepEqual((await f.api('/api/rooms/mine', login.cookie)).body.rooms.map(r => r.code), [live.p.room])
  // Room preservation is asserted; logout policy for existing approved media remains unspecified.
})

for (const action of ['disable', 'reset-password']) test(`JT02/${action}: revoked admin cannot finish an already-open mutation`, {timeout: 20000}, async t => {
  const f = await fixture(t), target = await register(f)
  await f.accounts.createAdmin('AdminPending', password)
  const admin = await f.api('/api/login', null, {username: 'AdminPending', password})
  const pending = pendingBody(t, f.base, `/api/admin/users/${target.username}/${action}`, admin.cookie); await pending.ready
  assert.equal((await f.api('/api/logout', admin.cookie, {})).status, 200)
  assert.equal((await pending.finish({})).status, 403)
  assert.equal((await f.api('/api/login', null, {username: target.username, password})).status, 200)
  assert.equal((await f.api('/api/me', target.cookie)).body.user.username, target.username)
})

test('JT03: second admin reset defeats an unfinished temporary-password replacement', {timeout: 20000}, async t => {
  const f = await fixture(t), target = await register(f)
  await f.accounts.createAdmin('AdminResetRace', password)
  const admin = await f.api('/api/login', null, {username: 'AdminResetRace', password})
  const path = `/api/admin/users/${target.username}/reset-password`
  const first = await f.api(path, admin.cookie, {})
  const limited = await f.api('/api/login', null, {username: target.username, password: first.body.temporaryPassword})
  assert.equal(limited.body.mustChangePassword, true)
  const pending = pendingBody(t, f.base, '/api/password', limited.cookie); await pending.ready
  const second = await f.api(path, admin.cookie, {})
  assert.equal((await pending.finish({newPassword: 'ObsoleteNewPassword2026!'})).status, 401)
  const fresh = await f.api('/api/login', null, {username: target.username, password: second.body.temporaryPassword})
  assert.equal(fresh.status, 200); assert.equal(fresh.body.mustChangePassword, true)
  assert.equal((await f.api('/api/password', fresh.cookie, {newPassword: 'CurrentPassword2026!'})).status, 200)
  assert.equal((await f.api('/api/login', null, {username: target.username, password: 'ObsoleteNewPassword2026!'})).status, 401)
})

const absent = (peer, types) => assert.deepEqual(peer.messages.filter(msg => types.includes(msg.type)), [])
const resetMessages = (...peers) => { for (const peer of peers) peer.messages.length = 0 }
async function join(f, phone, room, cookie) {
  const peer = f.socket(`role=expert&room=${room}`, cookie), info = await peer.take('joined')
  const requested = await phone.take('join-request'); assert.equal(requested.participantId, info.participantId)
  return {peer, info}
}
async function approve(phone, viewer) {
  phone.send({type: 'approve', participantId: viewer.info.participantId})
  await viewer.peer.take('approved'); await phone.take('approved')
}

test('JT04: account creator takeover releases its old annotation lock without consuming another seat', {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f)
  const old = f.socket('role=expert&create=1', owner.cookie), original = await old.take('joined')
  const phone = f.socket(`role=phone&room=${original.room}`); await phone.take('joined'); await phone.take('join-request')
  phone.send({type: 'join-policy', askEach: true}); await barrier(phone)
  await approve(phone, {peer: old, info: original})
  const b = await join(f, phone, original.room); await approve(phone, b)
  old.send({type: 'freeze-request', id: 'before-takeover'}); await phone.take('freeze-request')
  resetMessages(phone, b.peer)
  const replacement = f.socket(`role=expert&room=${original.room}`, owner.cookie), renewed = await replacement.take('joined')
  assert.equal(renewed.participantId, original.participantId); assert.equal(renewed.token, original.token)
  assert.equal((await old.take('ended')).code, 'REPLACED'); assert.equal((await replacement.take('approved')).resumed, true)
  assert.equal((await phone.take('release-annotation')).from, original.participantId)
  b.peer.send({type: 'freeze-request', id: 'after-takeover'}); assert.equal((await phone.take('freeze-request')).id, 'after-takeover')
  const rooms = (await f.api('/api/rooms/mine', owner.cookie)).body.rooms
  assert.equal(rooms[0].viewersOnline, 2)
  assert.equal((await f.api(`/api/rooms/${original.room}/end`, owner.cookie, {})).status, 200)
  assert.equal((await replacement.take('ended')).code, 'OWNER_ENDED')
})

test('JT05: replacement invited camera requires new consent before video, voice or annotations flow', {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f)
  const creator = f.socket('role=expert&create=1', owner.cookie), a = await creator.take('joined')
  const oldPhone = f.socket(`role=phone&room=${a.room}`), oldInfo = await oldPhone.take('joined')
  await oldPhone.take('join-request'); oldPhone.send({type: 'join-policy', askEach: true}); await barrier(oldPhone)
  await approve(oldPhone, {peer: creator, info: a})
  const b = await join(f, oldPhone, a.room); await approve(oldPhone, b)
  await oldPhone.close(); await creator.take('peer-left'); await b.peer.take('peer-left')
  const phone = f.socket(`role=phone&room=${a.room}`), current = await phone.take('joined')
  assert.notEqual(current.token, oldInfo.token)
  const requests = [await phone.take('join-request'), await phone.take('join-request')]
  assert.deepEqual(requests.map(m => m.participantId).sort(), [a.participantId, b.info.participantId].sort())
  await barrier(phone, creator, b.peer); resetMessages(phone, creator, b.peer)
  creator.send({type: 'viewer-signal', to: b.info.participantId, signal: {candidate: {candidate: 'blocked'}}})
  creator.send({type: 'freeze-request', id: 'blocked'})
  phone.send({type: 'fallback-frame', image: 'data:image/jpeg;base64,YQ=='})
  phone.send({type: 'signal', to: a.participantId, signal: {description: {type: 'offer'}}})
  await barrier(creator, phone, b.peer, creator)
  absent(phone, ['freeze-request']); absent(creator, ['fallback-frame', 'signal']); absent(b.peer, ['viewer-signal', 'fallback-frame'])
  await approve(phone, {peer: creator, info: a})
  phone.send({type: 'status', message: 'first-only'}); assert.equal((await creator.take('status')).message, 'first-only')
  await barrier(phone, b.peer); absent(b.peer, ['approved', 'status'])
  await approve(phone, b)
  creator.send({type: 'viewer-signal', to: b.info.participantId, signal: {candidate: {candidate: 'allowed'}}})
  assert.equal((await b.peer.take('viewer-signal')).from, a.participantId)
})

test('JT06: pending viewer leaving frees capacity, while approved disconnect reserves it for recovery', {timeout: 20000}, async t => {
  const f = await fixture(t, {maxViewers: 2}), owner = await register(f), live = await pair(f, owner.cookie)
  live.phone.send({type: 'join-policy', askEach: true}); await barrier(live.phone)
  const pending = await join(f, live.phone, live.p.room)
  assert.equal((await f.socket(`role=expert&room=${live.p.room}`).take('error')).code, 'ROOM_FULL')
  pending.peer.send({type: 'leave'}); await pending.peer.close(); await barrier(live.phone)
  const next = await join(f, live.phone, live.p.room); await approve(live.phone, next)
  await next.peer.close(); await live.phone.take('peer-left'); await barrier(live.phone)
  assert.equal((await f.socket(`role=expert&room=${live.p.room}`).take('error')).code, 'ROOM_FULL')
  const resumed = f.socket(`role=expert&room=${live.p.room}&token=${next.info.token}`), info = await resumed.take('joined')
  assert.equal(info.participantId, next.info.participantId); assert.equal((await resumed.take('approved')).resumed, true)
  resumed.send({type: 'leave'}); await resumed.close(); await barrier(live.phone)
  const last = await join(f, live.phone, live.p.room)
  assert.notEqual(last.info.participantId, info.participantId)
})

test('JT07: removal blocks account and token re-entry but not another account with the same guest label', {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f), viewerUser = await register(f), live = await pair(f, owner.cookie)
  live.phone.send({type: 'join-policy', askEach: true}); await barrier(live.phone)
  const target = await join(f, live.phone, live.p.room, viewerUser.cookie); await approve(live.phone, target)
  target.peer.send({type: 'freeze-request', id: 'removed-lock'}); await live.phone.take('freeze-request')
  live.phone.send({type: 'remove', participantId: target.info.participantId})
  assert.equal((await target.peer.take('ended')).code, 'REMOVED')
  assert.equal((await live.phone.take('release-annotation')).from, target.info.participantId)
  for (const [query, cookie] of [[`&token=${target.info.token}`, undefined], ['', viewerUser.cookie]]) {
    assert.equal((await f.socket(`role=expert&room=${live.p.room}${query}`, cookie).take('error')).code, 'REMOVED')
  }
  const guest = f.socket(`role=expert&room=${live.p.room}&name=${viewerUser.username}`), info = await guest.take('joined')
  assert.equal(info.name, `${viewerUser.username} (guest)`)
  assert.equal((await live.phone.take('join-request')).participantId, info.participantId)
  await barrier(guest); absent(guest, ['approved'])
  live.viewer.send({type: 'freeze-request', id: 'after-remove'}); assert.equal((await live.phone.take('freeze-request')).id, 'after-remove')
})

test('JT08: token from another room creates no cross-room authority or silent approval', {timeout: 20000}, async t => {
  const f = await fixture(t), owner = await register(f), other = await register(f)
  const a = await pair(f, owner.cookie), b = await pair(f, other.cookie)
  b.phone.send({type: 'join-policy', askEach: true}); await barrier(b.phone)
  const outsider = f.socket(`role=expert&room=${b.p.room}&token=${a.v.token}`), joined = await outsider.take('joined')
  assert.notEqual(joined.participantId, a.v.participantId); assert.notEqual(joined.token, a.v.token)
  assert.equal((await b.phone.take('join-request')).participantId, joined.participantId)
  resetMessages(a.phone, a.viewer, b.phone, b.viewer, outsider)
  outsider.send({type: 'freeze-request', id: 'forbidden'})
  outsider.send({type: 'end-room'}); outsider.send({type: 'clear'})
  await barrier(outsider, a.phone, b.phone)
  absent(a.phone, ['freeze-request', 'clear', 'ended']); absent(b.phone, ['freeze-request', 'clear', 'ended'])
  a.viewer.send({type: 'freeze-request', id: 'original-still-valid'})
  assert.equal((await a.phone.take('freeze-request')).id, 'original-still-valid')
  assert.equal((await f.api('/api/rooms/mine', other.cookie)).body.rooms.length, 1)
})
