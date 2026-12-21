import {execFileSync} from 'node:child_process'
import {X509Certificate, createPrivateKey, randomBytes} from 'node:crypto'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {createServer as http} from 'node:http'
import {createServer as https} from 'node:https'
import {BlockList, isIPv4} from 'node:net'
import {networkInterfaces, tmpdir} from 'node:os'
import {join} from 'node:path'
import qr from 'qrcode-generator'
import mobile from '../src/locales/mobile.json' with {type: 'json'}
import {message} from './messages.mjs'

function pair(key) {
  const [en, zh] = mobile[key]
  return `${en}<span lang="zh-CN">${zh}</span>`
}

export function lanAddress(interfaces, override) {
  const candidates = []
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      const ip = entry.address
      if (entry.internal || !isIPv4(ip) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) continue
      if (override === ip) return entry
      if (!/vmware|virtual|vethernet|hyper-v|wsl|loopback|docker|vbox|tun|tap|vpn|tailscale|zerotier|wireguard|singbox/i.test(name)) {
        candidates.push(entry)
      }
    }
  }
  if (override || !candidates.length) throw new Error(message('lanMissing'))
  if (candidates.length > 1) console.warn(message('lanOptions', {addresses: candidates.map(i => i.address).join(', ')}))
  return candidates[0]
}

// Discard the CA key after signing the server certificate.
export function certificates(ip, folder) {
  if (!isIPv4(ip)) throw new Error('Invalid IPv4')
  mkdirSync(folder, {recursive: true, mode: 0o700})
  const file = join(folder, ip + '.json')
  try {
    const {key, cert, ca} = JSON.parse(readFileSync(file, 'utf8'))
    const leaf = new X509Certificate(cert), root = new X509Certificate(ca)
    if (leaf.checkIP(ip) && leaf.checkPrivateKey(createPrivateKey(key)) && leaf.verify(root.publicKey)
      && Date.parse(leaf.validTo) > Date.now() + 86400000) return {key, cert, root}
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const cwd = mkdtempSync(join(tmpdir(), 'pointhere-lan-'))
  const run = (...args) => execFileSync('openssl', args, {cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']})
  try {
    const name = 'PointHere LAN ' + randomBytes(5).toString('hex')
    writeFileSync(join(cwd, 'request.cnf'), '[req]\ndistinguished_name=dn\n[dn]\n')
    const common = ['-config', 'request.cnf', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256']
    run('req', ...common, '-x509', '-days', '91', '-subj', '/CN=' + name, '-keyout', 'ca.key', '-out', 'ca.crt',
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign')
    run('req', ...common, '-subj', '/CN=' + ip, '-keyout', 'server.key', '-out', 'server.csr')
    writeFileSync(join(cwd, 'extensions'), ['basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth', 'subjectAltName=IP:' + ip].join('\n'))
    const cert = run('x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial',
      '-sha256', '-days', '90', '-extfile', 'extensions')
    const key = readFileSync(join(cwd, 'server.key'), 'utf8'), ca = readFileSync(join(cwd, 'ca.crt'), 'utf8')
    writeFileSync(file, JSON.stringify({key, cert, ca}), {mode: 0o600})
    return {key, cert, root: new X509Certificate(ca)}
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(message('openssl'))
    throw error
  } finally { rmSync(cwd, {recursive: true, force: true}) }
}

function code(link) {
  const image = qr(0, 'M')
  image.addData(link)
  image.make()
  return image.createSvgTag({margin: 12, cellSize: 5})
}

function bind(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', error => reject(error.code === 'EADDRINUSE'
      ? new Error(message('addressBusy', {address: `${host}:${port}`})) : error))
    server.listen(port, host, resolve)
  })
}

export function prepareLan(port) {
  if (port >= 65535) throw new Error(message('lanPort'))
  const {address: ip, cidr} = lanAddress(networkInterfaces(), process.env.LAN_IP)
  const subnet = new BlockList()
  subnet.addSubnet(ip, Number(cidr.split('/')[1]))
  const {key, cert, root} = certificates(ip, 'data/lan-tls')
  const origin = 'https://' + ip + ':' + (port + 1)
  const download = 'http://' + ip + ':' + port + '/PointHere.cer'
  const phone = origin + '/phone.html'
  const restrict = server => server.prependListener('connection', socket => {
    if (!subnet.check(socket.remoteAddress)) socket.destroy()
  })
  return {
    origin,
    setup(res) {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'})
      res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <title>PointHere · LAN setup</title>
        <style>
          body{font:16px/1.5 system-ui;max-width:900px;margin:4vh auto;padding:0 24px;color:#182942}
          section{display:flex;gap:28px;align-items:center;border-top:1px solid #ddd;padding:16px 0}
          small{overflow-wrap:anywhere}svg{flex:none;max-width:100%;height:auto}
          [lang=zh-CN]{display:block;color:#53627a;font-size:.92em;margin-top:4px}
          @media(max-width:680px){section{flex-direction:column;gap:0}}
        </style>
        <h1>${pair('title')}</h1><p>${pair('network')}</p>
        <section>${code(download)}<div><h2>${pair('download')}</h2>
        <p>${download}</p><p>${pair('verify')}</p>
        <small>${root.subject}<br>${root.fingerprint256}</small>
        <p>${pair('trust')}</p></div></section>
        <section>${code(phone)}<div><h2>${pair('scan')}</h2><p>${phone}</p>
        <p>${pair('reuse')}</p></div></section></html>`)
    },
    async listen(desktop, handler) {
      const mobile = restrict(https({key, cert}, handler))
      // Forward both /ws and Next HMR, preserving the original TLS socket.
      mobile.on('upgrade', (req, socket, head) => desktop.emit('upgrade', req, socket, head))
      const installer = restrict(http((req, res) => {
        if (req.method !== 'GET' || req.url !== '/PointHere.cer') return res.writeHead(404).end()
        res.writeHead(200, {'Content-Type': 'application/x-x509-ca-cert', 'Cache-Control': 'no-store'})
        res.end(root.raw)
      }))
      await bind(desktop, port, '127.0.0.1')
      await bind(installer, port, ip)
      await bind(mobile, port + 1, ip)
      console.log(message('lanReady', {desktop: `http://localhost:${port}`, phone}))
    },
  }
}
