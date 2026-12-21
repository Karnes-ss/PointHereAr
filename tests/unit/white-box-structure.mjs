import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {createRoomAttempts} from '../../server/room-attempts.js'
import {createRoom, participant, expired, activeViewers, roomStatus} from '../../server/room-model.js'
import {createRoomServer} from '../../server/rooms.js'
import {sampleFrame} from '../../src/client/ar/frame-alignment.js'
import {projectStrokeOnPlane} from '../../src/client/ar/spatial-stroke.js'
import {invitationLink} from '../../src/client/shared/share-link.js'
import {sessionToken, sessionCookie, validateCredentials} from '../../server/accounts.js'

const owner = {id: 'owner', username: 'owner'}
test('WS01: sliding failure window, lazy expiry and prune over zero/one/many entries', () => {
  let now = 0
  const attempts = createRoomAttempts(() => now)
  attempts.prune()
  attempts.fail('A')
  now = 599999
  for (let i = 0; i < 9; i++) attempts.fail('A')
  attempts.fail('B')
  assert.equal(attempts.blocked('A'), true)
  now = 600000
  attempts.prune()
  assert.equal(attempts.blocked('A'), true, 'Each failure extends the window')
  now = 1199999
  assert.equal(attempts.blocked('A'), false, 'Lookup expires at equality without prune')
  assert.equal(attempts.fail('A'), false, 'Expired count starts again at one')
  attempts.prune()
  assert.equal(attempts.blocked('B'), false)
  attempts.reset('missing')
})

test('WS02: expiry equality and viewer-state combinations', () => {
  const room = createRoom('ABC234', 'phone', owner, 0, 100)
  assert.equal(expired(room, 100, 50), false)
  assert.equal(expired(room, 101, 50), true)
  room.activated = true
  assert.equal(Boolean(expired(room, 1000, 50)), false)
  room.phone.lastDisconnectAt = 0
  assert.equal(expired(room, 50, 50), false)
  assert.equal(expired(room, 51, 50), true)
  for (const readyState of [undefined, 0, 1, 2, 3]) {
    for (const approvedOnce of [false, true]) {
      for (const removed of [false, true]) for (const rejected of [false, true]) {
        const viewer = {...participant(room, 'expert', null), ws: {readyState}, approvedOnce, removed, rejected}
        room.viewers = new Map([[viewer.id, viewer]])
        assert.equal(activeViewers(room).length, !removed && !rejected && (readyState === 1 || approvedOnce) ? 1 : 0)
      }
    }
  }
  room.phone.ws = {readyState: 1}
  const online = {...participant(room, 'expert', null), ws: {readyState: 1}, approved: true, approvedOnce: true}
  const offline = {...participant(room, 'expert', null), approvedOnce: true}
  room.viewers = new Map([[online.id, online], [offline.id, offline]])
  assert.equal(roomStatus(room), 'In progress', 'An active pair takes precedence over another reconnecting viewer')
  online.approved = false
  assert.equal(roomStatus(room), 'Reconnecting')
})

test('WS03: sweep deletes multiple rooms/seats during iteration and honors lock equality', () => {
  let now = 100
  const service = createRoomServer({accounts: {}, iceServers: () => [], now: () => now, reconnectLifetimeMs: 50, annotationIdleMs: 20})
  try {
    service.sweep()
    assert.equal(service.endRoom('missing'), false)
    for (const code of ['ABC234', 'DEF567']) service.rooms.set(code, createRoom(code, 'phone', owner, 0, 99))
    const live = createRoom('GHI789', 'phone', owner, 0, 100)
    live.activated = true
    live.phone.ws = {readyState: 1, send() {}, close() {}}
    for (let i = 0; i < 3; i++) {
      const viewer = participant(live, 'expert', null)
      viewer.approvedOnce = true
      viewer.lastDisconnectAt = i === 2 ? 50 : 49
      live.viewers.set(viewer.id, viewer)
    }
    live.lock = {holder: [...live.viewers.keys()][2], touchedAt: 80}
    service.rooms.set(live.code, live)
    service.sweep()
    assert.deepEqual([...service.rooms.keys()], [live.code])
    assert.equal(live.viewers.size, 1)
    assert.ok(live.lock)
    now++
    service.sweep()
    assert.equal(live.viewers.size, 0)
    assert.equal(live.lock, null)
    for (const code of ['JKL234', 'MNP567']) service.rooms.set(code, createRoom(code, 'expert', owner, now, 100))
    assert.equal(service.endRoomsCreatedBy('other'), 0)
    assert.equal(service.endRoomsCreatedBy(owner.id), 3)
    assert.equal(service.rooms.size, 0)
  } finally { service.close() }
})

test('WS04: grayscale loop handles one/multiple pixels and source dimension precedence', t => {
  const draws = []
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'document', descriptor); else delete globalThis.document })
  globalThis.document = {createElement: () => ({getContext: () => ({
    drawImage: (...args) => draws.push(args),
    getImageData: (x, y, width, height) => ({data: Uint8Array.from({length: width * height * 4}, (_, i) => [255, 0, 0, 255][i % 4])}),
  })})}
  for (const [source, width, height] of [[{width: 1, height: 1}, 1, 1], [{width: 2, height: 2}, 2, 2],
    [{videoWidth: 512, videoHeight: 256, naturalWidth: 4, naturalHeight: 4}, 256, 128],
    [{naturalWidth: 2, naturalHeight: 1, width: 5, height: 5}, 2, 1]]) {
    const result = sampleFrame(source)
    assert.equal(result.width, width); assert.equal(result.height, height)
    assert.equal(result.pixels.length, width * height)
    assert.ok(result.pixels.every(value => value === 76))
    assert.deepEqual(draws.at(-1), [source, 0, 0, width, height])
  }
})

test('WS05: stroke guards, open depth interval, even median and empty/single/multiple points', () => {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100)
  const hit = z => ({x: 0, y: 0, z: -z})
  for (const [points, hits, cam] of [[null, [], camera], [[], null, camera], [[], [hit(1), hit(2)], null], [[], [null, hit(1)], camera]]) {
    assert.equal(projectStrokeOnPlane(points, hits, cam), null)
  }
  assert.equal(projectStrokeOnPlane([], [hit(0.05), hit(10), hit(-1), hit(1)], camera), null)
  for (const points of [[], [[0.5, 0.5]], [[0.2, 0.3], [0.8, 0.7]]]) {
    const result = projectStrokeOnPlane(points, [hit(1), hit(3), hit(0.05), hit(10)], camera)
    assert.equal(result.points.length, points.length)
    for (const point of result.points) assert.ok(Math.abs(point.z + 2) < 1e-9)
  }
})

test('WS06: cookie parsing loop, malformed encoding and credential boundaries', () => {
  for (const input of [undefined, '', 'a=1;b=2', 'ph_session=%ZZ']) assert.equal(sessionToken(input), null)
  assert.equal(sessionToken('a=1; ph_session=a%3Db=c; z=2'), 'a=b=c')
  assert.equal(sessionToken('ph_session=first;ph_session=second'), 'first')
  assert.match(sessionCookie('a=b', true), /^ph_session=a%3Db;.*; Secure$/)
  assert.match(sessionCookie(null, false), /Max-Age=0$/)
  for (const length of [4, 20]) for (const passwordLength of [8, 128]) validateCredentials('a'.repeat(length), 'p'.repeat(passwordLength))
  for (const [name, password] of [['abc', '12345678'], ['a'.repeat(21), '12345678'], ['abcd', '1234567'], ['abcd', 'p'.repeat(129)], [null, '12345678'], ['abcd', null]]) {
    assert.throws(() => validateCredentials(name, password), {status: 400})
  }
})

test('WS07: invitation origin local/public and fetch/configuration failures', async t => {
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location')
  t.after(() => { if (locationDescriptor) Object.defineProperty(globalThis, 'location', locationDescriptor); else delete globalThis.location })
  globalThis.location = {hostname: 'example.org', origin: 'https://example.org'}
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  assert.equal(await invitationLink('/phone?room=ABC234'), 'https://example.org/phone?room=ABC234')
  assert.equal(fetch.mock.callCount(), 0)
  for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
    globalThis.location.hostname = hostname
    await assert.rejects(invitationLink('/phone'), /public HTTPS/)
  }
  for (const response of [{ok: false}, {ok: true, json: async () => ({})}, {ok: true, json: async () => ({origin: 'http://example.org'})}]) {
    fetch.mock.mockImplementation(async () => response)
    await assert.rejects(invitationLink('/phone'), /public HTTPS/)
  }
  fetch.mock.mockImplementation(async () => ({ok: true, json: async () => ({origin: 'https://public.example'})}))
  assert.equal(await invitationLink('/phone'), 'https://public.example/phone')
})
