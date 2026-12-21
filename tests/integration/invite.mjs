import assert from 'node:assert/strict'
import {WebSocket} from 'ws'
import {registerCookie} from '../helpers/account.mjs'

const base = (process.env.BASE_URL || 'http://localhost:5173').replace(/^http/, 'ws')
const {cookie} = await registerCookie(base)

async function connect(query) {
  const ws = new WebSocket(`${base}/ws?${query}`, query === 'role=phone' ? {headers: {Cookie: cookie}} : {})
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(data.toString())))
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  return {
    ws, messages,
    send(value) { ws.send(JSON.stringify(value)) },
    async take(type, timeout = 2000) {
      const started = Date.now()
      while (Date.now() - started < timeout) {
        const index = messages.findIndex(message => message.type === type)
        if (index !== -1) return messages.splice(index, 1)[0]
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`Timed out waiting for ${type}: ${JSON.stringify(messages)}`)
    },
  }
}

const clients = []
try {
  const phone = await connect('role=phone'); clients.push(phone)
  const room = (await phone.take('joined')).room
  const otherPhone = await connect('role=phone'); clients.push(otherPhone)
  await otherPhone.take('joined')
  const rejectedExpert = await connect(`role=expert&room=${room}`); clients.push(rejectedExpert)
  const rejectedJoined = await rejectedExpert.take('joined')
  await phone.take('join-request')
  assert.equal(otherPhone.messages.some(message => message.type === 'join-request'), false)

  rejectedExpert.send({type: 'signal', signal: {description: {type: 'offer', sdp: 'unapproved'}}})
  rejectedExpert.send({type: 'freeze-request', id: 'blocked'})
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(phone.messages.some(message => ['signal', 'freeze-request'].includes(message.type)), false, 'Media and annotations must be blocked before approval')

  phone.send({type: 'reject', participantId: rejectedJoined.participantId})
  await rejectedExpert.take('rejected')
  const expert = await connect(`role=expert&room=${room}`); clients.push(expert)
  const expertJoined = await expert.take('joined')
  await phone.take('join-request')

  phone.send({type: 'approve', participantId: expertJoined.participantId})
  await phone.take('approved')
  await expert.take('approved')
  expert.send({type: 'freeze-request', id: 'allowed'})
  assert.equal((await phone.take('freeze-request')).id, 'allowed')
  assert.equal(otherPhone.messages.some(message => message.type === 'freeze-request'), false, 'Rooms must stay isolated')

  phone.send({type: 'annotate', id: 'camera-cannot-annotate', x: 0.5, y: 0.5})
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(expert.messages.some(message => message.id === 'camera-cannot-annotate'), false, 'Camera page must not annotate')
  expert.send({type: 'annotate', id: 'annotation-page-can-annotate', x: 0.5, y: 0.5})
  assert.equal((await phone.take('annotate')).id, 'annotation-page-can-annotate')

  phone.send({type: 'end-room'})
  await expert.take('ended')
  console.log('PASS: Blocked access before approval, declined invites, messaging after approval, room isolation and termination')
} finally {
  clients.forEach(client => client.ws.close())
}
