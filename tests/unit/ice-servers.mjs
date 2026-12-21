import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {createIceServers} from '../../server/ice-servers.js'

const turn = 'turn:203.0.113.5:3478?transport=udp,turn:203.0.113.5:3478?transport=tcp'

assert.deepEqual(createIceServers({})(), [{urls: ['stun:stun.l.google.com:19302']}])
assert.deepEqual(createIceServers({STUN_URLS: 'stun:203.0.113.5:3478', TURN_URLS: turn, TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p'})(), [
  {urls: ['stun:203.0.113.5:3478']},
  {urls: ['turn:203.0.113.5:3478?transport=udp', 'turn:203.0.113.5:3478?transport=tcp'], username: 'u', credential: 'p'},
])

// coturn's use-auth-secret: username "expiry:label", password base64(HMAC-SHA1(secret, username))
const issued = createIceServers({TURN_URLS: turn, TURN_SECRET: 'shared-secret', TURN_TTL: '3600'}, () => 1_700_000_000_500)('viewer-1')[1]
assert.equal(issued.username, `${1_700_000_000 + 3600}:viewer-1`)
assert.equal(issued.credential, createHmac('sha1', 'shared-secret').update(issued.username).digest('base64'))
assert.equal(createIceServers({TURN_URLS: turn, TURN_SECRET: 's'}, () => 0)()[1].username, '86400:guest', 'Default lifetime is one day')

for (const [env, message] of [
  [{TURN_URLS: turn, TURN_SECRET: 's', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p'}, /cannot be combined/],
  [{TURN_SECRET: 's'}, /Set TURN_URLS/],
  [{TURN_URLS: turn, TURN_USERNAME: 'u'}, /both TURN_USERNAME and TURN_CREDENTIAL/],
  [{TURN_URLS: 'stun:203.0.113.5:3478', TURN_SECRET: 's'}, /only turn:/],
  [{TURN_URLS: turn, TURN_SECRET: 's', TURN_TTL: '30'}, /TURN_TTL/],
]) assert.throws(() => createIceServers(env), message)
console.log('PASS: Fixed and temporary TURN credentials, HMAC, default lifetime and configuration checks')

// ?turn-only=1 makes every connection use the relay only
globalThis.location = {search: '?turn-only=1', protocol: 'http:', host: 'localhost'}
let config
globalThis.RTCPeerConnection = class { constructor(options) { config = options } close() {} }
const {createPeer} = await import('../../src/client/shared/room.js')
createPeer(() => {}, () => {}, () => {}, [{urls: 'turn:203.0.113.5:3478'}]).close()
assert.equal(config.iceTransportPolicy, 'relay')
console.log('PASS: turn-only=1 forces relay transport')
