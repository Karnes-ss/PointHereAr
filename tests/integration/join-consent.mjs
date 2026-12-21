import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createRoomServer} from '../../server/rooms.js'
import {roomSocket} from '../helpers/socket.mjs'

const accounts = {userFor: token => token ? {id: token, username: token} : null}
const service = createRoomServer({accounts, iceServers: () => [], maxViewers: 5})
const server = createServer((req, res) => res.end())
server.on('upgrade', service.upgrade)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `ws://127.0.0.1:${server.address().port}`, clients = []
function connect(query, user) {
  const client = roomSocket(origin, query, user ? `ph_session=${user}` : null)
  clients.push(client); return client
}
async function barrier(peer) { peer.send({type: 'ping'}); await peer.take('pong') }
const asked = (phone, id) => phone.messages.some(msg => msg.type === 'join-request' && msg.participantId === id)

try {
  // The phone agrees once; anyone already waiting and anyone later comes straight in, and the phone is told who.
  const phone = connect('role=phone', 'owner'), p = await phone.take('joined')
  assert.equal(p.askEach, false)
  const first = connect(`role=expert&room=${p.room}&name=${encodeURIComponent('  Alex ‮ ')}`), a = await first.take('joined')
  assert.equal(a.name, 'Alex (guest)')
  const waiting = connect(`role=expert&room=${p.room}`), w = await waiting.take('joined')
  assert.equal((await phone.take('join-request')).name, 'Alex (guest)')
  await phone.take('join-request')
  phone.send({type: 'approve', participantId: a.participantId})
  assert.equal((await first.take('approved')).auto, false)
  assert.equal((await waiting.take('approved')).auto, true)
  const later = connect(`role=expert&room=${p.room}&name=Alex`, 'member'), l = await later.take('joined')
  assert.equal(l.name, 'member', 'Accounts keep their username')
  const told = await phone.take('approved'), toldLater = [told, await phone.take('approved'), await phone.take('approved')].find(msg => msg.participantId === l.participantId)
  assert.equal(toldLater.auto, true); assert.equal(toldLater.name, 'member')
  await later.take('approved'); await barrier(phone)
  assert.equal(asked(phone, l.participantId), false)
  const twin = connect(`role=expert&room=${p.room}&name=Alex`), t = await twin.take('joined')
  assert.equal(t.name, 'Alex (guest) 2', 'Equal names stay distinguishable')
  await twin.take('approved'); await phone.take('approved')
  console.log('PASS: First approval admits queued and later viewers, notifies the phone and distinguishes guest names from usernames')

  // Asking each time brings requests back; an account let in before still comes back without asking.
  phone.send({type: 'join-policy', askEach: true}); await barrier(phone)
  const asking = connect(`role=expert&room=${p.room}`), k = await asking.take('joined')
  assert.equal((await phone.take('join-request')).participantId, k.participantId)
  later.send({type: 'leave'}); await phone.take('peer-left')
  const back = connect(`role=expert&room=${p.room}`, 'member'), b = await back.take('joined')
  assert.notEqual(b.participantId, l.participantId)
  assert.equal((await back.take('approved')).auto, true); await phone.take('approved')
  assert.equal(asked(phone, b.participantId), false)
  // Turning it off lets the waiting viewer in
  phone.send({type: 'join-policy', askEach: false})
  assert.equal((await asking.take('approved')).auto, true); await phone.take('approved')
  console.log('PASS: Per-viewer approval remembers returning accounts. Disabling it admits waiting viewers')

  // Someone the phone turned down is always asked, by credential and by account.
  for (const viewer of [first, waiting, twin, asking, back]) { viewer.send({type: 'leave'}); await phone.take('peer-left') }
  phone.send({type: 'join-policy', askEach: true}); await barrier(phone)
  const guest = connect(`role=expert&room=${p.room}`), g = await guest.take('joined')
  const account = connect(`role=expert&room=${p.room}`, 'stranger'), s = await account.take('joined')
  await phone.take('join-request'); await phone.take('join-request')
  phone.send({type: 'reject', participantId: g.participantId}); await guest.take('rejected')
  phone.send({type: 'reject', participantId: s.participantId}); await account.take('rejected')
  phone.send({type: 'join-policy', askEach: false}); await barrier(phone)
  const guestAgain = connect(`role=expert&room=${p.room}&token=${g.token}`), ga = await guestAgain.take('joined')
  const accountAgain = connect(`role=expert&room=${p.room}`, 'stranger'), sa = await accountAgain.take('joined')
  await barrier(guestAgain); await barrier(accountAgain); await barrier(phone)
  assert.equal(guestAgain.messages.some(msg => msg.type === 'approved'), false)
  assert.equal(accountAgain.messages.some(msg => msg.type === 'approved'), false)
  assert.ok(asked(phone, ga.participantId) && asked(phone, sa.participantId))
  console.log('PASS: Rejected guests and accounts must obtain approval again')

  // The setting survives a phone reconnect
  phone.send({type: 'join-policy', askEach: true}); await barrier(phone)
  await phone.close()
  const phoneBack = connect(`role=phone&room=${p.room}&token=${p.token}`, 'owner')
  assert.equal((await phoneBack.take('joined')).askEach, true)
  console.log('PASS: The phone retains its approval setting after reconnecting')

  // A different phone taking over an invited camera seat decides afresh: nobody is let in without asking.
  const host = connect('role=expert&create=1', 'host'), h = await host.take('joined')
  const camera = connect(`role=phone&room=${h.room}`), c = await camera.take('joined')
  await camera.take('join-request'); camera.send({type: 'approve', participantId: h.participantId}); await host.take('approved')
  const extra = connect(`role=expert&room=${h.room}`); await extra.take('joined'); await extra.take('approved')
  await camera.close(); await barrier(host)
  const otherPhone = connect(`role=phone&room=${h.room}`), o = await otherPhone.take('joined')
  assert.notEqual(o.token, c.token)
  await otherPhone.take('join-request'); await otherPhone.take('join-request'); await barrier(otherPhone)
  assert.equal(otherPhone.messages.some(msg => msg.type === 'approved'), false)
  const newcomer = connect(`role=expert&room=${h.room}`, 'host-friend'), n = await newcomer.take('joined')
  assert.equal((await otherPhone.take('join-request')).participantId, n.participantId)
  console.log('PASS: Replacing the invited phone requires fresh consent for all viewers')
} finally {
  for (const client of clients) await client.close().catch(() => {})
  service.close(); server.close()
}
