import test from 'node:test'
import assert from 'node:assert/strict'
import {connectRoom, connectionNotice, mediaRetry} from '../src/room.js'
import {clock, replaceGlobal, element} from './helpers/white-box.mjs'

function fixture(t, onMessage) {
  let room
  t.after(() => room?.close())
  const time = clock(t), listeners = new Map(), sockets = [], states = [], messages = []
  replaceGlobal(t, 'location', {protocol: 'https:', host: 'example.org'})
  replaceGlobal(t, 'window', {addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name)})
  replaceGlobal(t, 'WebSocket', class {
    static OPEN = 1; static CLOSED = 3
    readyState = 0; bufferedAmount = 0; sent = []
    constructor(url) { this.url = url; sockets.push(this) }
    send(data) { this.sent.push(JSON.parse(data)) }
    open() { this.readyState = 1; this.onopen() }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.() }
    message(data) { this.onmessage({data: JSON.stringify(data)}) }
  })
  room = connectRoom('expert', null, onMessage || (msg => messages.push(msg)), (...args) => states.push(args), null, true)
  return {room, time, listeners, sockets, states, messages}
}
const joined = reconnectWindowMs => ({type: 'joined', room: 'ABC234', token: 'secret', reconnectWindowMs})

test('WR01: exponential retry cap, online shortcut, stale socket and cleanup', t => {
  const f = fixture(t)
  const first = f.sockets[0]
  first.open(); first.message(joined(300000))
  assert.match(first.url, /create=1/)
  first.close()
  for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
    const count = f.sockets.length
    f.time.advance(delay - 1)
    assert.equal(f.sockets.length, count)
    f.time.advance(1)
    assert.equal(f.sockets.length, count + 1)
    const url = new URL(f.sockets.at(-1).url)
    assert.equal(url.searchParams.get('token'), 'secret')
    assert.equal(url.searchParams.has('create'), false)
    f.sockets.at(-1).close()
  }
  f.listeners.get('online')()
  const current = f.sockets.at(-1)
  current.open(); current.message(joined(300000))
  assert.equal(f.states.at(-1)[0], 'reconnected')
  const count = f.messages.length
  first.message({type: 'ended'}); first.onclose(); first.onopen()
  assert.equal(f.messages.length, count)
  f.listeners.get('offline')()
  f.time.advance(1000)
  assert.notEqual(f.sockets.at(-1), current, 'Successful join resets the retry delay')
  f.listeners.get('pagehide')()
  assert.equal(f.time.timers.size, 0)
  assert.equal(f.listeners.size, 0)
})

for (const offset of [-1, 0, 1]) test(`WR02/${offset}: join before/at/after deadline`, t => {
  const f = fixture(t), first = f.sockets[0]
  first.open(); first.message(joined(5000)); first.close()
  f.time.advance(1000)
  f.time.set(1005000 + offset)
  f.sockets.at(-1).message(joined(5000))
  assert.equal(f.states.at(-1)[0], offset < 0 ? 'reconnected' : 'expired')
  if (offset >= 0) assert.equal(f.time.timers.size, 0)
})

test('WR03: countdown expiry and heartbeat 25000/25001ms with pong refresh', t => {
  const f = fixture(t), socket = f.sockets[0]
  socket.open(); socket.message(joined(5000))
  const heartbeat = [...f.time.timers.values()].find(timer => timer.delay === 10000).fn
  f.time.set(1025000); heartbeat()
  assert.equal(socket.readyState, 1)
  assert.deepEqual(socket.sent.at(-1), {type: 'ping'})
  socket.message({type: 'pong'})
  assert.equal(f.messages.length, 1, 'Pong is not delivered as an application message')
  f.time.set(1050001); heartbeat()
  assert.equal(socket.readyState, 3)
  f.time.advance(5000)
  assert.equal(f.states.at(-1)[0], 'expired')
  assert.equal(f.time.timers.size, 0)
})

for (const type of ['ended', 'rejected', 'error']) test(`WR04/${type}: terminal messages stop reconnection`, t => {
  const f = fixture(t), first = f.sockets[0]
  first.open(); first.message(joined(5000)); first.close()
  f.time.advance(1000)
  f.sockets.at(-1).message({type})
  assert.equal(f.time.timers.size, 0)
  assert.equal(f.listeners.size, 0)
  assert.equal(f.messages.at(-1).type, type)
  if (type === 'error') assert.equal(f.states.at(-1)[0], 'expired')
})

test('WR05: rejected async callback is logged', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const f = fixture(t, async () => { throw new Error('callback failed') })
  f.sockets[0].message({type: 'status'})
  await Promise.resolve()
  assert.equal(warn.mock.callCount(), 1)
})

test('WR06: synchronous callback should use the same error handling', {todo: 'Synchronous onMessage exceptions escape Promise.resolve'}, t => {
  t.mock.method(console, 'warn', () => {})
  const f = fixture(t, () => { throw new Error('callback failed') })
  assert.doesNotThrow(() => f.sockets[0].message({type: 'status'}))
})

test('WR07: notice countdown, recovery hide timer and media retry success/failure', async t => {
  const time = clock(t), noticeElement = element(), notice = connectionNotice(noticeElement)
  notice.recovered()
  assert.equal(time.timers.size, 0)
  notice.wait(time.now() + 61000)
  assert.match(noticeElement.textContent, /1:01/)
  time.advance(1000)
  assert.match(noticeElement.textContent, /1:00/)
  notice.state('reconnected'); time.advance(3999)
  assert.equal(noticeElement.classList.contains('hidden'), false)
  time.advance(1)
  assert.equal(noticeElement.classList.contains('hidden'), true)
  notice.wait(time.now() + 1000, 'Peer away', 'Peer expired'); time.advance(1000)
  assert.equal(noticeElement.textContent, 'Peer expired')
  const button = element(); let failures = 0
  const retry = mediaRetry(button, async () => { throw new Error('failed') }, () => failures++)
  retry.connection('disconnected'); time.advance(14999)
  assert.equal(failures, 0)
  time.advance(1); assert.equal(failures, 1)
  retry.connection('connected'); assert.equal(button.classList.contains('hidden'), true)
  button.onclick(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.equal(failures, 2)
  retry.clear(); notice.clear()
  assert.equal(time.timers.size, 0)
})
