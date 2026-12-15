import {createIceServers} from '../server/ice-servers.js'
import {label, message} from './messages.mjs'

const turn = createIceServers()('manual-check')[1]
if (!turn?.username) {
  console.error(message('turnMissing'))
  process.exit(1)
}
const host = turn.urls[0].replace(/^turns?:/, '').split(/[:?]/)[0]
console.log(label('turnUrls') + turn.urls.join(', '))
console.log(label('username') + turn.username)
console.log(label('password') + turn.credential)
console.log('\n' + message('checkRelay'))
console.log(`docker run --rm --network host --entrypoint turnutils_uclient coturn/coturn:4.18.0 -y -u '${turn.username}' -w '${turn.credential}' ${host}`)
