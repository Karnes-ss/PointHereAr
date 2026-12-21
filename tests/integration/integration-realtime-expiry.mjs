import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture, register, pair, sleep, barrier} from '../helpers/integration-server.mjs'

test('N10-real: real 60s lock, 5min reconnect and 15min invite deadlines', {timeout: 960000}, async t => {
  const f = await fixture(t), owner = await register(f)
  const waiting = f.socket('role=phone', owner.cookie), invitation = await waiting.take('joined')
  const inviteStart = Date.now()
  assert.ok(invitation.expiresIn > 899000)
  const disconnected = await pair(f, owner.cookie), active = await pair(f, owner.cookie)
  active.viewer.send({type: 'freeze-request', id: 'real-time'})
  await active.phone.take('freeze-request')
  const lockStart = Date.now()
  await disconnected.phone.close()
  const left = await disconnected.viewer.take('peer-left')
  assert.ok(left.reconnectUntil - Date.now() > 299000)
  console.log('START real durations', new Date().toISOString())
  const deadline = inviteStart + 901500
  let checkedLock = false, checkedReconnect = false, lastMinute = -1
  while (Date.now() < deadline) {
    const elapsed = Date.now() - inviteStart, minute = Math.floor(elapsed / 60000)
    if (minute !== lastMinute) { console.log(`elapsed ${minute} min`); lastMinute = minute }
    if (!checkedLock && Date.now() - lockStart > 60500) {
      active.viewer.send({type: 'ping'}); await active.viewer.take('pong')
      f.rooms.sweep()
      assert.equal((await active.phone.take('release-annotation')).from, active.v.participantId)
      assert.equal(f.rooms.rooms.get(active.p.room).lock, null)
      checkedLock = true; console.log('PASS real 60s lock release')
    }
    if (!checkedReconnect && Date.now() > left.reconnectUntil + 500) {
      // Public list triggers expiry, as real clients do; no clock is replaced.
      await f.api('/api/rooms/mine', owner.cookie)
      assert.equal((await disconnected.viewer.take('ended')).code, 'ROOM_EXPIRED')
      assert.equal((await f.socket(`role=phone&room=${disconnected.p.room}&token=${disconnected.p.token}`).take('error')).code, 'ROOM_NOT_FOUND')
      checkedReconnect = true; console.log('PASS real 5min reconnect expiry')
    }
    assert.equal(waiting.messages.some(m => m.type === 'ended'), false, 'Invitation must remain before 15min')
    await sleep(Math.min(1000, Math.max(0, deadline - Date.now())))
    if (Date.now() > inviteStart + 899000) break
  }
  await sleep(Math.max(0, deadline - Date.now()))
  await f.api('/api/rooms/mine', owner.cookie)
  assert.equal((await waiting.take('ended')).code, 'ROOM_EXPIRED')
  assert.equal((await f.socket(`role=expert&room=${invitation.room}`).take('error')).code, 'ROOM_NOT_FOUND')
  await barrier(active.phone, active.viewer)
  assert.equal(active.viewer.messages.some(m => m.type === 'ended'), false, 'Activated room survives invite deadline')
  assert.ok(checkedLock && checkedReconnect)
  console.log('PASS real 15min invite expiry; activated room alive', new Date().toISOString())
})
