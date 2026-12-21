import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn, execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {createIceServers} from '../../server/ice-servers.js'
import {fixture, register, sleep} from '../helpers/integration-server.mjs'
import {launchBrowser} from '../helpers/browser.mjs'

test('N09: real coturn expiry, fresh allocation failure and reapproval credentials recovery', {timeout: 90000}, async t => {
  const distro = process.env.TURN_TEST_DISTRO || 'Ubuntu-22.04'
  const root = process.env.TURN_TEST_ROOT || execFileSync('wsl', ['-d', distro, '--', 'realpath', 'test-results/integration-tools/turn/root'], {encoding: 'utf8'}).trim()
  await mkdir('test-results/integration-tools', {recursive: true})
  const ip = execFileSync('wsl', ['-d', distro, '--', 'hostname', '-I'], {encoding: 'utf8'}).trim().split(/\s+/)[0]
  const port = 34791, secret = randomBytes(24).toString('hex')
  const pidfile = `/tmp/pointhere-integration-turn-${process.pid}.pid`
  let output = ''
  const turn = spawn('wsl', ['-d', distro, '--', 'env', `LD_LIBRARY_PATH=${root}/usr/lib/x86_64-linux-gnu`, `${root}/usr/bin/turnserver`,
    '-n', `--listening-ip=${ip}`, `--relay-ip=${ip}`, `--listening-port=${port}`, '--min-port=50100', '--max-port=50130',
    '--use-auth-secret', `--static-auth-secret=${secret}`, '--realm=integration.local', '--allow-loopback-peers',
    '--no-tls', '--no-dtls', '--no-cli', '--log-file=stdout', `--pidfile=${pidfile}`],
    {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']})
  turn.stdout.on('data', d => { output += d }); turn.stderr.on('data', d => { output += d })
  t.after(async () => {
    // Stop precisely the PID recorded by this isolated server; no system service is touched.
    if (turn.exitCode === null) execFileSync('wsl', ['-d', distro, '--', 'python3', '-c', "import os,signal,sys; pid=int(open(sys.argv[1]).read()); os.kill(pid,signal.SIGTERM)", pidfile], {windowsHide: true})
    await writeFile('test-results/integration-tools/turn-run.log', output)
  })
  await sleep(1500)
  assert.equal(turn.exitCode, null, output)
  let offset = -50000 // Production minimum TTL=60s, issued as if already 50s old.
  const iceServers = createIceServers({TURN_URLS: `turn:${ip}:${port}?transport=tcp`, TURN_SECRET: secret, TURN_TTL: '60', STUN_URLS: ''}, () => Date.now() + offset)
  const f = await fixture(t, {iceServers}), owner = await register(f)
  const phone = f.socket('role=phone', owner.cookie), p = await phone.take('joined')
  const viewer = f.socket(`role=expert&room=${p.room}`), v = await viewer.take('joined'); await phone.take('join-request')
  phone.send({type: 'approve', participantId: v.participantId})
  const approved = await viewer.take('approved'); await phone.take('approved')
  const browser = await launchBrowser({headless: true}); t.after(() => browser.close())
  const page = await browser.newPage(); await page.goto('about:blank')
  async function connect(servers, keep = false) {
    return page.evaluate(async ({iceServers, keep}) => {
      const a = new RTCPeerConnection({iceServers, iceTransportPolicy: 'relay'}), b = new RTCPeerConnection({iceServers, iceTransportPolicy: 'relay'})
      window.__turnPeers ||= []; window.__turnPeers.push(a, b)
      const candidates = [], errors = []
      a.onicecandidateerror = e => errors.push(e.errorCode)
      const pendingA = [], pendingB = []
      a.onicecandidate = e => { if (e.candidate) { candidates.push(e.candidate.type); b.remoteDescription ? b.addIceCandidate(e.candidate).catch(() => {}) : pendingB.push(e.candidate) } }
      b.onicecandidate = e => { if (e.candidate) a.remoteDescription ? a.addIceCandidate(e.candidate).catch(() => {}) : pendingA.push(e.candidate) }
      const channel = a.createDataChannel('integration')
      const message = new Promise(resolve => { b.ondatachannel = e => { e.channel.onmessage = m => resolve(m.data) } })
      channel.onopen = () => channel.send('relay-roundtrip')
      await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription)
      for (const c of pendingB) await b.addIceCandidate(c)
      await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription)
      for (const c of pendingA) await a.addIceCandidate(c)
      const result = await Promise.race([message, new Promise(resolve => setTimeout(() => resolve(null), 12000))])
      const stats = [...(await a.getStats()).values()]
      const selected = stats.find(s => s.type === 'candidate-pair' && s.state === 'succeeded')
      const local = stats.find(s => s.id === selected?.localCandidateId)
      if (keep) window.__kept = {a, b, channel, previousSdp: a.localDescription.sdp}
      else { a.close(); b.close() }
      return {result, candidates, errors, candidateType: local?.candidateType}
    }, {iceServers: servers, keep})
  }
  const first = await connect(approved.iceServers, true)
  console.log('fresh credential relay:', first)
  assert.equal(first.result, 'relay-roundtrip'); assert.equal(first.candidateType, 'relay')
  const turnConfig = approved.iceServers.find(s => s.username)
  const expiry = Number(turnConfig.username.split(':')[0]) * 1000
  await sleep(Math.max(0, expiry - Date.now() + 1500))
  const restarted = await page.evaluate(async () => {
    const {a, b, channel, previousSdp} = window.__kept
    await a.setLocalDescription(await a.createOffer({iceRestart: true}))
    await b.setRemoteDescription(a.localDescription)
    await b.setLocalDescription(await b.createAnswer())
    await a.setRemoteDescription(b.localDescription)
    await new Promise(resolve => setTimeout(resolve, 2500))
    const result = {state: a.connectionState, changed: a.localDescription.sdp !== previousSdp, channel: channel.readyState}
    a.close(); b.close()
    return result
  })
  console.log('existing allocation ICE restart after credential expiry:', restarted)
  assert.equal(restarted.changed, true)
  assert.equal(restarted.state, 'connected'); assert.equal(restarted.channel, 'open')
  const expired = await connect(approved.iceServers)
  console.log('expired credential allocation:', expired)
  assert.equal(expired.result, null)
  offset = 0
  await viewer.close()
  const recovered = f.socket(`role=expert&room=${p.room}&token=${v.token}`)
  await recovered.take('joined')
  const refreshed = await recovered.take('approved')
  assert.equal(refreshed.resumed, true)
  assert.notEqual(refreshed.iceServers.find(s => s.username).username, turnConfig.username)
  const retry = await connect(refreshed.iceServers)
  console.log('reapproval fresh credential relay:', retry)
  assert.equal(retry.result, 'relay-roundtrip'); assert.equal(retry.candidateType, 'relay')
})
