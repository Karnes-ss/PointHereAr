import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {createAccounts} from '../server/accounts.js'
import {label, message} from './messages.mjs'

async function readPasswords() {
  if (!process.stdin.isTTY) {
    const input = createInterface({input: process.stdin})
    const lines = input[Symbol.asyncIterator]()
    try {
      process.stdout.write(label('adminPassword'))
      const first = await lines.next()
      process.stdout.write(label('confirmPassword'))
      const second = await lines.next()
      if (first.done || second.done) throw new Error(message('passwordRequired'))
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
          if (char === '\u0003') return finish(new Error(message('cancelled')))
          if (char === '\r' || char === '\n') return finish()
          if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
          else if (char >= ' ' && char !== '\u001b') value += char
        }
      }
      process.stdin.on('data', data)
    })
  }
  return [await secret(label('hiddenPassword')), await secret(label('confirmPassword'))]
}

let accounts
try {
  const username = process.argv[2]
  if (!username) throw new Error(message('adminUsage'))
  const [password, confirm] = await readPasswords()
  if (password !== confirm) throw new Error(message('passwordMismatch'))
  accounts = createAccounts(process.env.DATABASE_FILE || fileURLToPath(new URL('../data/pointhere.db', import.meta.url)))
  await accounts.createAdmin(username, password)
  console.log(message('adminCreated', {username}))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally { accounts?.close() }
