import assert from 'node:assert/strict'
import WebSocket from 'ws'
import {registerCookie} from './helpers/account.mjs'

const origin = process.env.TEST_WS_URL || 'ws://127.0.0.1:5173'
const {cookie} = await registerCookie(origin)

function connect(query) {
  const ws = new WebSocket(`${origin}/ws?${query}`, query.includes('role=expert') ? {headers: {Cookie: cookie}} : {})
  const queue = []
  const waiters = []
  ws.on('message', data => {
    const message = JSON.parse(data.toString())
    if (waiters.length) waiters.shift()(message)
    else queue.push(message)
  })
  return {
    ws,
    next: () => queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for room message')), 5000)
      waiters.push(message => { clearTimeout(timeout); resolve(message) })
    }),
  }
}

const expert = connect('role=expert&create=1')
const clients = [expert]
try {
  const created = await expert.next()
  assert.equal(created.type, 'joined')
  const phone = connect(`role=phone&room=${created.room}`)
  clients.push(phone)
  assert.equal((await phone.next()).room, created.room)
  assert.equal((await phone.next()).type, 'join-request')
  assert.equal((await expert.next()).type, 'peer-arrived')
  phone.ws.send(JSON.stringify({type: 'approve'}))
  assert.equal((await expert.next()).type, 'approved')
  assert.equal((await phone.next()).type, 'approved')

  const invalid = connect('role=phone&room=ZZZZZZ')
  clients.push(invalid)
  const error = await invalid.next()
  assert.equal(error.type, 'error')
  assert.match(error.message, /房间不存在|过期/)
  console.log('PASS: invited phone joins the correct room; invalid room is rejected')
} finally {
  clients.forEach(client => client.ws.close())
}
