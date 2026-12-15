import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {setTimeout as sleep} from 'node:timers/promises'
import {message} from './messages.mjs'

const providerName = provider => provider === 'ssh' ? 'localhost.run' : 'Cloudflare'

export function tunnelAddress(line) {
  return line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|\||$)/i)?.[0].toLowerCase()
}

export function sshAddress(line) {
  if (!line.startsWith('{')) return
  try {
    const {type, subject} = JSON.parse(line)
    if (type === 'run.localhost.tunnel.registered' && /^[a-z0-9-]+\.(?:app\.)?lhr\.life$/.test(subject)) {
      return 'https://' + subject
    }
  } catch { /* Ignore unrelated SSH messages. */ }
}

function connect(port, provider) {
  const options = {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']}
  if (provider === 'cloudflare') {
    return spawn('cloudflared', ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`], options)
  }
  // Anonymous forwarding only. Ignore user SSH configuration, keys and agent.
  return spawn('ssh', ['-F', 'none', '-T', '-o', 'BatchMode=yes', '-o', 'PubkeyAuthentication=no',
    '-o', 'IdentityAgent=none', '-o', 'IdentityFile=none', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UserKnownHostsFile=scripts/localhost.run.known_hosts', '-o', 'GlobalKnownHostsFile=none',
    '-o', 'ConnectTimeout=10', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=6',
    '-R', `80:127.0.0.1:${port}`, 'nokey@localhost.run', '--', '--output', 'json'], options)
}

export async function startMobile(server, port) {
  // Bind first to avoid forwarding traffic to another app.
  server.listen(port, '127.0.0.1')
  try {
    await once(server, 'listening')
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error(message('tunnelPortBusy', {port}))
    throw error
  }

  console.log(message('tunnelStarting'))
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0))
  const preferred = process.env.MOBILE_TUNNEL || 'auto'
  if (!['auto', 'ssh', 'cloudflare'].includes(preferred)) throw new Error(message('providerInvalid'))
  const providers = preferred === 'auto' ? ['cloudflare', 'ssh'] : [preferred]
  for (const provider of providers) {
    console.log(message('connecting', {provider: providerName(provider)}))
    const tunnel = connect(port, provider)
    const stop = () => tunnel.kill()
    process.once('exit', stop)
    try {
      return await waitForTunnel(tunnel, provider, preferred === 'auto' ? 20000 : 60000)
    } catch (error) {
      stop()
      process.off('exit', stop)
      const reason = error.code === 'ENOENT' ? message('toolMissing', {tool: provider === 'ssh' ? 'ssh' : 'cloudflared'}) : error.message
      if (provider === providers.at(-1)) throw new Error(reason)
      console.warn(reason + '\n' + message('fallback'))
    }
  }
}

export function waitForTunnel(tunnel, provider = 'cloudflare', timeout = 60000) {
  return new Promise((resolve, reject) => {
    let address, registered = false, ready = false, limited = false, timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      reject(new Error(message('timeout')))
    }, timeout)
    tunnel.once('error', error => { clearTimeout(timer); reject(error) })
    tunnel.once('close', code => {
      clearTimeout(timer)
      if (!ready && limited) return reject(Object.assign(new Error(message('rateLimit')), {code: 429}))
      const reason = message('tunnelExit', {provider: providerName(provider), code: code == null ? '' : ` (${code})`})
      if (!ready) return reject(new Error(reason))
      console.error(reason)
      process.exit(1)
    })
    for (const input of [tunnel.stdout, tunnel.stderr]) {
      createInterface({input}).on('line', line => {
        if (timedOut) return
        if (provider === 'cloudflare' && /\bERR\b|error|failed|incorrect usage|not defined/i.test(line)) console.error(line)
        if (provider === 'ssh' && /^(ssh:|Connection |Timeout,|Host key verification failed|client_loop:)/.test(line)) console.error(line)
        if (ready) {
          const updated = provider === 'ssh' && sshAddress(line)
          if (updated && updated !== address) {
            console.error(message('domainChanged'))
            process.exit(1)
          }
          return
        }
        if (/status 429/.test(line)) limited = true
        if (provider === 'ssh') {
          address = sshAddress(line)
          registered = !!address
        } else {
          address ||= tunnelAddress(line)
          if (line.includes('Registered tunnel connection')) registered = true
        }
        if (address && registered) {
          ready = true
          clearTimeout(timer)
          resolve(address)
        }
      })
    }
  })
}

export async function checkMobile(origin) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(2000)
    try {
      const response = await fetch(origin + '/api/share-origin', {signal: AbortSignal.timeout(15000), redirect: 'error'})
      if (response.ok && (await response.json()).origin === origin) {
        console.log(message('verified', {url: origin + '/phone.html'}))
        return
      }
    } catch { /* DNS may still be propagating. */ }
  }
  console.warn(message('unverified', {url: origin}))
}
