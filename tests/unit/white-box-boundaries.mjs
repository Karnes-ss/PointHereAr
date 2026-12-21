import test from 'node:test'
import assert from 'node:assert/strict'
import {WebSocket} from 'ws'
import {clientAddress, isSecure} from '../../server/client-address.js'
import {createRoomAttempts} from '../../server/room-attempts.js'
import {createRoom, participant, expired, activeViewers, members, roomStatus} from '../../server/room-model.js'
import {indexWorldPoints, createFeatureAnchor, estimateAnchorOffset} from '../../src/client/ar/feature-anchor.js'
import {alignFrames, sampleFrame} from '../../src/client/ar/frame-alignment.js'
import {dropHeight, DROP_MS, reducedMotion} from '../../src/client/ar/drop.js'
import {safeNext, passwordUrl, currentUser, login} from '../../src/lib/session.ts'

test('WB01: redirect validation rejects off-site and control-character paths', () => {
  for (const input of [null, undefined, [], 0, '', 'https://outside.invalid', '//outside.invalid', '/\\outside.invalid', '/\t/outside.invalid', '/\u0000x', '/\u007fx']) {
    assert.equal(safeNext(input, '/account'), '/account')
  }
  for (const input of ['/', '/account', '/expert?room=ABC234#view', '/\u8def\u5f84?q=%20']) assert.equal(safeNext(input), input)
  assert.equal(passwordUrl('//outside.invalid'), '/set-password?next=%2F')
})

test('WB02: forwarded headers only affect client identity and HTTPS when proxy is trusted', () => {
  const previous = process.env.TRUST_PROXY
  const req = {headers: {'x-forwarded-for': 'spoofed, 203.0.113.20', 'x-forwarded-proto': ' HTTPS '}, socket: {remoteAddress: '127.0.0.1'}}
  try {
    process.env.TRUST_PROXY = ''
    assert.equal(clientAddress(req), '127.0.0.1')
    assert.equal(isSecure(req), false)
    req.socket.encrypted = true
    assert.equal(isSecure(req), true)
    process.env.TRUST_PROXY = '1'
    assert.equal(clientAddress(req), '203.0.113.20')
    assert.equal(isSecure(req), true)
    req.headers['x-forwarded-proto'] = 'http'
    assert.equal(isSecure(req), false)
    req.headers['x-forwarded-for'] = '   '
    assert.equal(clientAddress(req), '127.0.0.1')
    assert.equal(clientAddress({headers: {}, socket: {}}), '')
  } finally {
    if (previous === undefined) delete process.env.TRUST_PROXY
    else process.env.TRUST_PROXY = previous
  }
})

test('WB03: tenth failed room guess locks one address, expiry and reset release it', () => {
  let now = 1000
  const attempts = createRoomAttempts(() => now)
  for (let i = 0; i < 9; i++) assert.equal(attempts.fail('A'), false)
  assert.equal(attempts.blocked('A'), false)
  assert.equal(attempts.fail('A'), true)
  assert.equal(attempts.blocked('A'), true)
  assert.equal(attempts.blocked('B'), false)
  now += 599999
  assert.equal(attempts.blocked('A'), true)
  now++
  attempts.prune()
  assert.equal(attempts.blocked('A'), false)
  for (let i = 0; i < 10; i++) attempts.fail('A')
  attempts.reset('A')
  assert.equal(attempts.blocked('A'), false)
})

const owner = {id: 'owner', username: 'owner'}
const connected = () => ({readyState: WebSocket.OPEN})
test('WB04: invitation and phone reconnect have separate expiry conditions', () => {
  const room = createRoom('ABC234', 'phone', owner, 1000, 900000)
  assert.equal(expired(null, 0, 300000), true)
  assert.equal(expired(room, 900999, 300000), false)
  assert.equal(expired(room, 901001, 300000), true)
  room.activated = true
  room.phone.ws = connected()
  assert.equal(expired(room, 2000000, 300000), false)
  room.phone.ws = null
  room.phone.lastDisconnectAt = 2000000
  assert.equal(expired(room, 2299999, 300000), false)
  assert.equal(expired(room, 2300001, 300000), true)
  room.phone.ws = connected()
  assert.equal(expired(room, 2300001, 300000), false)
})

test('WB05: participant filtering and room status follow approval and connection state', () => {
  const room = createRoom('ABC234', 'phone', owner, 0, 900000)
  assert.equal(roomStatus(room), 'Waiting to join')
  const viewer = participant(room, 'expert', null)
  assert.equal(viewer.name, 'Viewer 1')
  room.viewers.set(viewer.id, viewer)
  room.phone.ws = connected()
  viewer.ws = connected()
  assert.equal(roomStatus(room), 'Waiting for approval')
  viewer.approved = viewer.approvedOnce = room.activated = true
  assert.equal(roomStatus(room), 'In progress')
  assert.equal(members(room).find(p => p.id === 'phone').isCreator, true)
  viewer.ws = null
  assert.equal(activeViewers(room).length, 1)
  assert.equal(roomStatus(room), 'Reconnecting')
  viewer.removed = true
  assert.equal(activeViewers(room).length, 0)
  viewer.removed = false
  viewer.rejected = true
  assert.equal(activeViewers(room).length, 0)
  const expertRoom = createRoom('DEF567', 'expert', owner, 0, 900000)
  const creator = expertRoom.viewers.get(expertRoom.creatorViewerId)
  creator.ws = connected()
  assert.equal(members(expertRoom)[0].isCreator, true)
})

test('WB06: feature indexing rejects invalid coordinates and anchors cap nearby references', () => {
  assert.equal(indexWorldPoints(null).size, 0)
  const indexed = indexWorldPoints([null, {id: 1, position: {x: NaN, y: 0, z: 0}}, {id: 0, position: {x: 0, y: 0, z: 0}}])
  assert.equal(indexed.size, 1)
  assert.equal(indexed.has('0'), true)
  assert.equal(createFeatureAnchor({x: Infinity, y: 0, z: 0}, indexed), null)
  assert.equal(createFeatureAnchor({x: 0, y: 0, z: 0}, {}), null)
  const many = indexWorldPoints(Array.from({length: 20}, (_, i) => ({id: i, position: {x: i / 100, y: 0, z: 0}})))
  const anchor = createFeatureAnchor({x: 0, y: 0, z: 0}, many)
  assert.equal(anchor.references.length, 12)
  assert.equal(anchor.references[0].id, '0')
  assert.equal(anchor.references.at(-1).id, '11')
})

test('WB07: anchor correction accepts 0.6m but rejects larger jumps and disagreement', () => {
  const points = [0, 1, 2].map(id => ({id, position: {x: 0, y: id / 10, z: 0}}))
  const anchor = createFeatureAnchor({x: 0, y: 0, z: 0}, indexWorldPoints(points))
  const shifted = dx => indexWorldPoints(points.map(p => ({...p, position: {...p.position, x: dx}})))
  assert.equal(estimateAnchorOffset(anchor, shifted(0.6)).x, 0.6)
  assert.equal(estimateAnchorOffset(anchor, shifted(0.6001)), null)
  assert.equal(estimateAnchorOffset(anchor, indexWorldPoints(points.map((p, i) => ({...p, position: {...p.position, x: i / 2}})))), null)
  assert.equal(estimateAnchorOffset(null, shifted(0)), null)
  assert.equal(estimateAnchorOffset(anchor, {}), null)
})

test('WB08: frame alignment rejects missing frames and nonfinite target coordinates', () => {
  const frame = {width: 160, height: 240, pixels: new Uint8Array(160 * 240)}
  assert.equal(sampleFrame({width: 0, height: 0}), null)
  assert.equal(alignFrames(null, frame, {x: 0.5, y: 0.5}), null)
  assert.equal(alignFrames(frame, frame, {x: NaN, y: 0.5}), null)
  assert.equal(alignFrames(frame, frame, {x: 0.5, y: Infinity}), null)
  assert.equal(alignFrames(frame, frame, null), null)
})

test('WB09: session helpers handle failed transport and invalid JSON', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => { throw new Error('network unavailable') }
    assert.equal(await currentUser(), null)
    assert.match((await login('someone', 'password')).error, /network/)
    globalThis.fetch = async () => ({json: async () => { throw new SyntaxError('bad JSON') }})
    assert.match((await login('someone', 'password')).error, /server/)
    assert.equal(await currentUser(), null)
    globalThis.fetch = async () => ({json: async () => ({user: {username: 'someone'}, mustChangePassword: true})})
    assert.deepEqual(await currentUser(), {username: 'someone', mustChangePassword: true})
    globalThis.fetch = async () => ({json: async () => ({user: null})})
    assert.equal(await currentUser(), null)
  } finally { globalThis.fetch = original }
})

test('WB10: drop animation respects boundary times and reduced-motion preference', () => {
  assert.equal(dropHeight(-1), 1)
  assert.equal(dropHeight(0), 1)
  assert.equal(dropHeight(DROP_MS * 0.4), 0)
  assert.ok(Math.abs(dropHeight(DROP_MS * 0.58) - 10 / 70) < 1e-9)
  assert.ok(Math.abs(dropHeight(DROP_MS * 0.86) - 3 / 70) < 1e-9)
  assert.equal(dropHeight(DROP_MS), 0)
  assert.equal(dropHeight(DROP_MS + 1), 0)
  const original = globalThis.matchMedia
  try {
    delete globalThis.matchMedia
    assert.equal(reducedMotion(), false)
    globalThis.matchMedia = query => ({matches: query === '(prefers-reduced-motion: reduce)'})
    assert.equal(reducedMotion(), true)
    globalThis.matchMedia = () => ({matches: false})
    assert.equal(reducedMotion(), false)
  } finally {
    if (original === undefined) delete globalThis.matchMedia
    else globalThis.matchMedia = original
  }
})
