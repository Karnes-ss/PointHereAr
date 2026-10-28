import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {createAccounts} from '../server/accounts.js'

async function readPasswords() {
  if (!process.stdin.isTTY) {
    const input = createInterface({input: process.stdin})
    const lines = input[Symbol.asyncIterator]()
    try {
      process.stdout.write('管理员密码：')
      const first = await lines.next()
      process.stdout.write('确认密码：')
      const second = await lines.next()
      if (first.done || second.done) throw new Error('请填写密码并确认')
      return [first.value, second.value]
    } finally { input.close() }
  }
  async function secret(prompt) {
    process.stdout.write(prompt)
    process.stdin.setRawMode(true); process.stdin.resume()
    return new Promise((resolve, reject) => {
      let value = ''
      function finish(error) {
        process.stdin.removeListener('data', data)
        process.stdin.setRawMode(false); process.stdin.pause()
        process.stdout.write('\n')
        if (error) reject(error); else resolve(value)
      }
      function data(chunk) {
        for (const char of chunk.toString('utf8')) {
          if (char === '\u0003') return finish(new Error('已取消'))
          if (char === '\r' || char === '\n') return finish()
          if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
          else if (char >= ' ' && char !== '\u001b') value += char
        }
      }
      process.stdin.on('data', data)
    })
  }
  return [await secret('管理员密码（输入时不显示）：'), await secret('确认密码：')]
}

let accounts
try {
  const username = process.argv[2]
  if (!username) throw new Error('用法：npm run admin:create -- <用户名>')
  const [password, confirm] = await readPasswords()
  if (password !== confirm) throw new Error('两次输入的密码不一样')
  accounts = createAccounts(process.env.DATABASE_FILE || fileURLToPath(new URL('../data/pointhere.db', import.meta.url)))
  await accounts.createAdmin(username, password)
  console.log(`管理员 ${username} 已创建，请到 /login 登录后打开 /admin`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally { accounts?.close() }
