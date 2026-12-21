import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter, once} from 'node:events'
import {PassThrough} from 'node:stream'
import {createServer} from 'node:http'
import {sshAddress, startMobile, tunnelAddress, waitForTunnel} from '../../scripts/dev-mobile.mjs'
import {lanAddress} from '../../scripts/dev-lan.mjs'
import messages from '../../src/locales/cli.json' with {type: 'json'}
import mobile from '../../src/locales/mobile.json' with {type: 'json'}
import {message} from '../../scripts/messages.mjs'

test('mobile and CLI messages use English first and keep the same placeholders in both languages', () => {
  const placeholders = text => (text.match(/\{\w+\}/g) || []).sort()
  for (const [key, [en, zh]] of Object.entries({...messages, ...mobile})) {
    assert.doesNotMatch(en, /\p{Script=Han}/u, key)
    assert.match(zh, /\p{Script=Han}/u, key)
    assert.deepEqual(placeholders(en), placeholders(zh), key)
  }
  const url = 'https://example.test'
  const [en, zh] = message('verified', {url}).split('\n')
  assert.ok(en.startsWith('Tunnel verified') && en.includes(url))
  assert.ok(zh.includes(url) && /\p{Script=Han}/u.test(zh))
})

test('LAN QR prefers the physical NIC over VPN, VMware and WSL, with explicit adapter override', () => {
  const adapters = {
    singbox_tun: [{address: '172.18.0.1'}],
    'VMware VMnet8': [{address: '192.168.10.1'}],
    'vEthernet (WSL)': [{address: '172.27.160.1'}],
    Ethernet: [{address: 'fe80::1'}, {address: '192.168.50.171'}],
    WiFi: [{address: '10.0.0.2'}],
  }
  assert.equal(lanAddress(adapters, '10.0.0.2').address, '10.0.0.2')
  delete adapters.WiFi
  assert.equal(lanAddress(adapters).address, '192.168.50.171')
  assert.throws(() => lanAddress(adapters, '192.168.50.172'))
  assert.throws(() => lanAddress({lo: [{address: '127.0.0.1'}], vpn: [{address: '10.0.0.1'}]}))
})

const url = 'https://fresh-live-123.trycloudflare.com'
const child = () => Object.assign(new EventEmitter(), {stdout: new PassThrough(), stderr: new PassThrough()})

test('anonymous SSH accepts only registered tunnel events for the service domain', async () => {
  const proc = child()
  const ready = waitForTunnel(proc, 'ssh')
  const type = 'run.localhost.tunnel.registered', subject = 'fresh.app.lhr.life'
  assert.equal(sshAddress(JSON.stringify({type, subject: subject + '.example'})), undefined)
  assert.equal(sshAddress(JSON.stringify({type: 'notice', subject})), undefined)
  proc.stderr.write('https://admin.localhost.run/\n')
  proc.stdout.write(JSON.stringify({type, subject}) + '\n')
  assert.equal(await ready, 'https://' + subject)
})

test('mobile accepts only temporary HTTPS hosts, not help links or lookalikes', () => {
  assert.equal(tunnelAddress('INF | ' + url + ' |'), url)
  for (const value of ['https://developers.cloudflare.com/', url + '.example', url + '@example.com', url.replace('https', 'http')]) {
    assert.equal(tunnelAddress(value), undefined)
  }
})

test('mobile waits for registration and handles split log lines on either stream', async () => {
  const proc = child()
  const ready = waitForTunnel(proc)
  proc.stderr.write('INF | https://fresh-')
  proc.stderr.write('live-123.trycloudflare.com  |\r\n')
  assert.equal(await Promise.race([ready, Promise.resolve('waiting')]), 'waiting')
  proc.stdout.write('INF Registered tunnel connection connIndex=0\n')
  assert.equal(await ready, url)
})

test('mobile rejects failed, rate limited and missing tunnels without using an old URL', async () => {
  for (const code of [429, 'ENOENT', 1]) {
    const proc = child()
    const ready = waitForTunnel(proc)
    if (code === 'ENOENT') proc.emit('error', Object.assign(new Error(), {code}))
    else {
      if (code === 429) proc.stderr.write('status 429\n')
      proc.emit('close', 1)
    }
    await assert.rejects(ready, code === 1 ? /tunnel stopped/ : {code})
  }
})

test('mobile refuses to tunnel an occupied port', async t => {
  const other = createServer().listen(0, '127.0.0.1')
  t.after(() => other.close())
  await once(other, 'listening')
  await assert.rejects(startMobile(createServer(), other.address().port), /Port \d+ is in use/)
})

test('late registration from a timed out provider cannot stop the fallback', async () => {
  const proc = child()
  await assert.rejects(waitForTunnel(proc, 'cloudflare', 1), /timed out/)
  proc.stderr.write(url + '\nRegistered tunnel connection\n')
  proc.emit('close', 1)
})
