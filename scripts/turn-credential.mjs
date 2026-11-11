// Prints one temporary TURN login and a ready test command, for checking the relay by hand.
// On the server: docker compose exec app node scripts/turn-credential.mjs
import {createIceServers} from '../server/ice-servers.js'

const turn = createIceServers()('manual-check')[1]
if (!turn?.username) {
  console.error('没有配置 TURN：需要 TURN_URLS 和 TURN_SECRET（或固定的 TURN_USERNAME、TURN_CREDENTIAL）')
  process.exit(1)
}
const host = turn.urls[0].replace(/^turns?:/, '').split(/[:?]/)[0]
console.log(`TURN 地址：${turn.urls.join(', ')}`)
console.log(`用户名：${turn.username}`)
console.log(`密码：${turn.credential}`)
console.log('\n在服务器上测试“两端都走中继”（丢包接近 0 为正常）：')
console.log(`docker run --rm --network host --entrypoint turnutils_uclient coturn/coturn:4.18.0 -y -u '${turn.username}' -w '${turn.credential}' ${host}`)
