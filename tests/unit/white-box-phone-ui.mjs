import test from 'node:test'
import assert from 'node:assert/strict'
import {createPhoneUi} from '../../src/client/phone/ui.js'
import {clock, replaceGlobal, element} from '../helpers/white-box.mjs'

function fixture(t) {
  const time = clock(t), nodes = new Map(), sent = []
  const node = () => ({...element(), dataset: {}, attributes: {}, children: [], scrollTop: 99,
    setAttribute(name, value) { this.attributes[name] = value },
    append(...children) { this.children.push(...children) }, replaceChildren(...children) { this.children = children }})
  replaceGlobal(t, 'document', {createElement: node})
  replaceGlobal(t, 'isSecureContext', true)
  replaceGlobal(t, 'location', {hostname: 'example.org', origin: 'https://example.org', reload: t.mock.fn()})
  replaceGlobal(t, 'navigator', {clipboard: {writeText: t.mock.fn(async () => {})}})
  replaceGlobal(t, 'sessionStorage', {removeItem: t.mock.fn()})
  replaceGlobal(t, 'confirm', () => false)
  const s = {$: id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id) },
    connections: new Map(), arCompatible: true, send: msg => sent.push(msg), code: 'ABC234',
    room: {close: t.mock.fn()}, stopMedia: t.mock.fn(), clearMarkers: t.mock.fn(),
    startAR: t.mock.fn(), startSim: t.mock.fn(), acquireMicrophone: t.mock.fn(),
    resetConnection: id => s.connections.delete(id), discardFreeze: t.mock.fn()}
  Object.assign(s, createPhoneUi(s)); s.bindPhoneUi()
  return {s, time, sent}
}

test('the tracking pill writes once per change, including a change in active state alone', t => {
  const {s} = fixture(t)
  const pill = s.$('tracking-pill'), writes = []
  Object.defineProperty(pill, 'textContent', {set: value => writes.push(value)})
  for (let i = 0; i < 600; i++) s.pill('Tracking', true)
  assert.equal(pill.classList.contains('good'), true)
  s.pill('Tracking')
  assert.equal(pill.classList.contains('good'), false)
  s.pill('Camera off')
  assert.equal(pill.title, 'Camera off')
  assert.deepEqual(writes, ['Tracking', 'Camera off'])
})

test('WU01: repeated toggles preserve accessible state; ordinary status does not expand', t => {
  const {s} = fixture(t)
  for (const collapsed of [true, false, true, false]) {
    s.$('phone-controls-toggle').onclick()
    assert.equal(s.controlsCollapsed, collapsed)
    assert.equal(s.$('phone-controls-panel').dataset.collapsed, String(collapsed))
    assert.equal(s.$('phone-controls-content').classList.contains('hidden'), collapsed)
    assert.equal(s.$('phone-controls-toggle').attributes['aria-expanded'], String(!collapsed))
    assert.equal(s.$('phone-controls-toggle').attributes['aria-label'], collapsed ? 'Show controls' : 'Hide controls')
  }
  s.$('phone-controls-toggle').onclick(); s.status('Tracking')
  assert.equal(s.controlsCollapsed, true)
})

for (const reason of ['terminalMessage', 'arPreparationFailed', 'arAttemptFailed']) test(`WU02/${reason}: errors reveal controls and reset scroll`, t => {
  const {s} = fixture(t)
  s.$('phone-controls-toggle').onclick(); s[reason] = true; s.status('Please retry')
  assert.equal(s.controlsCollapsed, false); assert.equal(s.$('phone-controls-content').scrollTop, 0)
  assert.equal(s.$('phone-status').textContent, 'Please retry')
})

test('WU03: approval availability follows camera readiness and simulation', t => {
  const {s} = fixture(t)
  for (const [state, disabled, label] of [
    [{}, true, 'Preparing camera…'], [{arReady: true}, false, 'Allow & open camera'],
    [{arCompatible: false}, true, 'This phone can’t open the AR camera'],
    [{arPreparationFailed: true}, true, 'Camera unavailable'],
    [{running: true}, false, 'Allow sharing'], [{simulationEnabled: true}, false, 'Allow sharing'],
  ]) {
    Object.assign(s, {arReady: false, running: false, simulationEnabled: false, arCompatible: true, arPreparationFailed: false}, state)
    s.updateApprovalButton()
    assert.equal(s.$('approve-join').disabled, disabled); assert.equal(s.$('approve-join').textContent, label)
  }
  for (const [running, approved, label] of [[false, true, 'Camera off'], [true, false, 'Camera preview'], [true, true, 'Sharing camera']]) {
    Object.assign(s, {running, approved}); s.updateCameraLabel(); assert.equal(s.$('phone-mode-label').textContent, label)
  }
})

test('WU04: duplicate requests remain FIFO; approve/reject empty queues send nothing', t => {
  const {s, sent} = fixture(t)
  s.$('phone-controls-toggle').onclick()
  s.showJoinRequest({participantId: 'A', name: 'Alice'})
  s.showJoinRequest({participantId: 'B'})
  s.showJoinRequest({participantId: 'A', name: 'Duplicate'})
  assert.equal(s.joinRequests.length, 2); assert.equal(s.controlsCollapsed, false)
  assert.match(s.$('join-request-text').textContent, /^Alice/)
  s.$('approve-join').onclick(); assert.deepEqual(sent, [], 'Cannot approve while the camera is not ready')
  s.arReady = true; s.$('approve-join').onclick()
  assert.equal(s.startAR.mock.callCount(), 1)
  assert.match(s.$('join-request-text').textContent, /^Someone/)
  s.$('reject-join').onclick()
  assert.deepEqual(sent, [{type: 'approve', participantId: 'A'}, {type: 'reject', participantId: 'B'}])
  s.$('approve-join').onclick(); s.$('reject-join').onclick()
  assert.equal(sent.length, 2); assert.equal(s.$('join-request').classList.contains('hidden'), true)
})

test('WU05: consent policy changes explanatory text without dropping pending requests', t => {
  const {s, sent} = fixture(t)
  s.showJoinRequest({participantId: 'A'})
  assert.equal(s.$('join-request-later').classList.contains('hidden'), false)
  s.$('ask-each').checked = true; s.$('ask-each').onchange({target: {checked: true}})
  assert.deepEqual(sent, [{type: 'join-policy', askEach: true}])
  assert.equal(s.$('join-request-later').classList.contains('hidden'), true)
  s.$('ask-each').checked = false; s.consented = true; s.showJoinRequest({participantId: 'A'})
  assert.equal(s.joinRequests.length, 1); assert.equal(s.$('join-request-later').classList.contains('hidden'), true)
  s.clearJoinRequests(); assert.equal(s.joinRequests.length, 0)
})

test('WU06: participant refresh closes only absent/offline/unapproved peers and prunes requests', t => {
  const {s, sent} = fixture(t)
  for (const id of ['active', 'offline', 'pending', 'gone']) s.connections.set(id, {})
  for (const participantId of ['active', 'offline', 'pending', 'gone']) s.showJoinRequest({participantId})
  const people = [
    {id: 'phone', role: 'phone', online: true, approved: true},
    {id: 'active', name: '<img src=x>', role: 'expert', online: true, approved: true},
    {id: 'offline', name: 'Bob', role: 'expert', online: false, approved: true},
    {id: 'pending', name: 'Carol', role: 'expert', online: true, approved: false},
  ]
  s.updateParticipants(people)
  assert.deepEqual([...s.connections.keys()], ['active'])
  assert.deepEqual(s.joinRequests.map(r => r.participantId), ['pending'])
  assert.equal(s.$('phone-viewer-count').textContent, '1 watching')
  const rows = s.$('phone-viewer-list').children
  assert.equal(rows.length, 3); assert.equal(rows[0].children[0].textContent, '<img src=x>')
  assert.deepEqual(rows.map(row => row.children[0].children[0].textContent), ['Online', 'Reconnecting', 'Waiting for approval'])
  rows[0].children[1].onclick(); assert.deepEqual(sent, [])
  globalThis.confirm = () => true; rows[0].children[1].onclick()
  assert.deepEqual(sent, [{type: 'remove', participantId: 'active'}])
})

test('WU07: lock handover discards stale freezes and keeps the current holder snapshot', t => {
  const {s} = fixture(t)
  s.frozen = {owner: 'A'}; s.pendingFreeze = {owner: 'B'}
  s.updateLock({holder: 'B', name: 'Bob'})
  assert.deepEqual(s.discardFreeze.mock.calls.map(c => c.arguments), [['A']])
  assert.match(s.$('phone-lock-status').textContent, /Bob/)
  s.frozen = null; s.updateLock({holder: null})
  assert.deepEqual(s.discardFreeze.mock.calls.at(-1).arguments, ['B'])
  assert.equal(s.$('phone-lock-status').classList.contains('hidden'), true)
})

test('WU08: joining twice resets toast expiry at the exact four-second boundary', t => {
  const {s, time} = fixture(t)
  s.joinedToast('Alice'); time.advance(3999); s.joinedToast('Bob'); time.advance(1)
  assert.equal(s.$('join-toast').classList.contains('hidden'), false); assert.equal(s.$('join-toast').textContent, 'Bob joined')
  time.advance(3998); assert.equal(s.$('join-toast').classList.contains('hidden'), false)
  time.advance(1); assert.equal(s.$('join-toast').classList.contains('hidden'), true)
})

test('WU09: copy handles clipboard refusal and unavailable public link', async t => {
  const {s} = fixture(t)
  await s.$('copy-link').onclick()
  assert.deepEqual(navigator.clipboard.writeText.mock.calls[0].arguments, ['https://example.org/expert.html?room=ABC234'])
  navigator.clipboard.writeText = async () => { throw new Error('denied') }
  await s.$('copy-link').onclick(); assert.match(s.$('phone-status').textContent, /Send this link: https:/)
  location.hostname = 'localhost'; t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  await s.$('copy-link').onclick(); assert.match(s.$('phone-status').textContent, /public HTTPS/)
})

test('WU10: mute without track is harmless; clear and end clean up before navigation', t => {
  const {s, time, sent} = fixture(t)
  s.$('mute-phone').onclick()
  const track = {enabled: true}; s.micStream = {getAudioTracks: () => [track]}
  s.$('mute-phone').onclick(); assert.equal(track.enabled, false); assert.equal(s.$('mute-phone').textContent, 'Unmute')
  s.$('mute-phone').onclick(); assert.equal(track.enabled, true); assert.equal(s.$('audio-status').textContent, 'Microphone on')
  s.$('clear-phone').onclick(); assert.equal(s.clearMarkers.mock.callCount(), 1)
  s.$('end-phone').onclick()
  assert.deepEqual(sent, [{type: 'clear'}, {type: 'end-room'}])
  assert.equal(s.room.close.mock.callCount(), 1); assert.equal(s.stopMedia.mock.callCount(), 1)
  assert.deepEqual(sessionStorage.removeItem.mock.calls[0].arguments, ['pointhere-room-ABC234'])
  time.advance(99); assert.equal(location.href, undefined)
  time.advance(1); assert.equal(location.href, '/')
})
