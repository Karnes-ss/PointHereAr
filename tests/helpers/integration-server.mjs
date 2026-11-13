import {createServer} from 'node:http'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createAccounts} from '../../server/accounts.js'
import {createApiHandler} from '../../server/api.js'
import {createRoomServer} from '../../server/rooms.js'
import {roomSocket} from './socket.mjs'

export const password = 'Integration2026!'
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
export async function api(base, path, cookie, body) {
  const response = await fetch(`${base}${path}`, {method: body === undefined ? 'GET' : 'POST',
    headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})},
    ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(15000)})
  return {status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0]}
}
export async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pointhere-integration-'))
  const file = join(directory, 'accounts.db')
  const accounts = createAccounts(file)
  const rooms = createRoomServer({accounts, iceServers: () => [], ...options})
  const errors = []
  const handler = createApiHandler({accounts, roomServer: rooms})
  const server = createServer((req, res) => handler(req, res).catch(error => {
    errors.push(error.message); res.writeHead(500); res.end('{}')
  }))
  server.on('upgrade', rooms.upgrade)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`, peers = []
  t.after(async () => {
    rooms.close()
    await Promise.all(peers.map(p => p.close()))
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    accounts.close()
    // Retain the isolated database for failure diagnosis; never touches app data.
  })
  return {base, file, accounts, rooms, errors,
    api: (path, cookie, body) => api(base, path, cookie, body),
    socket(query, cookie) { const p = roomSocket(base.replace(/^http/, 'ws'), query, cookie); peers.push(p); return p },
  }
}
export async function register(f, username = `u${Math.random().toString(36).slice(2, 14)}`) {
  const result = await f.api('/api/register', null, {username, password})
  if (result.status !== 201) throw new Error(`Registration failed: ${JSON.stringify(result)}`)
  return {...result, username}
}
export async function pair(f, cookie) {
  const phone = f.socket('role=phone', cookie), p = await phone.take('joined')
  const viewer = f.socket(`role=expert&room=${p.room}`), v = await viewer.take('joined')
  await phone.take('join-request')
  phone.send({type: 'approve', participantId: v.participantId})
  await phone.take('approved'); await viewer.take('approved')
  return {phone, viewer, p, v}
}
export async function barrier(...peers) {
  for (const p of peers) { p.send({type: 'ping'}); await p.take('pong') }
}
