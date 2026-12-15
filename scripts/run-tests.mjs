import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {access, mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
if (args.some(arg => arg !== '--prod' && !arg.startsWith('--only='))) throw new Error('Usage: npm test -- [--prod] [--only=anchors,rooms]')
const production = args.includes('--prod')
const only = args.filter(arg => arg.startsWith('--only=')).flatMap(arg => arg.slice(7).split(',')).map(name => name.replace(/^test:/, ''))
const {scripts} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const names = Object.keys(scripts).filter(name => name.startsWith('test:'))
for (const name of only) if (!names.includes(`test:${name}`)) throw new Error(`Unknown test: ${name}`)
// Keep pure functions first, socket/API fixtures second, browser suites last.
const first = ['anchors', 'alignment', 'stroke', 'ice', 'realtime', 'room-lifecycle', 'room-code', 'invite', 'rooms', 'admin', 'multi-viewer', 'join-consent', 'server-guards']
const ordered = [...first.map(name => `test:${name}`), ...names.filter(name => !first.includes(name.slice(5)))]
  .filter(name => names.includes(name) && (!only.length || only.includes(name.slice(5))))
if (production) {
  try { await access(join(root, '.next/BUILD_ID')) }
  catch { throw new Error('Production build missing. Run npm run build first.') }
}

const listener = createServer()
await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve) })
const port = listener.address().port
await new Promise(resolve => listener.close(resolve))
const directory = await mkdtemp(join(tmpdir(), 'pointhere-tests-'))
const env = {...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: production ? 'production' : 'development',
  DATABASE_FILE: join(directory, 'test.db'), BASE_URL: `http://127.0.0.1:${port}`,
  // details.mjs checks a 15-minute invitation. Short expiry cases in admin/reconnect
  // create isolated fixtures with their own TTL, so do not shorten these globally.
  INVITE_LIFETIME_MS: '900000', TEMP_PASSWORD_TTL_MS: '86400000', TRUST_PROXY: '', MAX_ROOMS_PER_USER: '3',
  MAX_VIEWERS: '3', ANNOTATION_IDLE_MS: '60000'}
const npmCli = process.env.npm_execpath || resolve(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
const children = new Set()
let stopping = false
let cleanupPromise
function start(command, args) {
  const child = spawn(command, args, {cwd: root, env, stdio: 'inherit'})
  children.add(child)
  child.done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => { children.delete(child); resolve(code ?? (signal ? 1 : 0)) })
  })
  return child
}
async function stop(child) {
  if (!children.has(child)) return
  if (process.platform === 'win32') {
    const code = await new Promise(resolve => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {stdio: 'ignore'})
      killer.once('error', () => resolve(1)); killer.once('close', resolve)
    })
    if (code !== 0) {
      child.unref()
      throw new Error(`Could not stop process tree ${child.pid}. Check process permissions.`)
    }
  } else child.kill('SIGTERM')
  await child.done
}
function cleanup() {
  stopping = true
  return cleanupPromise ||= (async () => {
    await Promise.all([...children].map(stop))
    await rm(directory, {recursive: true, force: true, maxRetries: 10, retryDelay: 200})
  })()
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  process.exitCode = signal === 'SIGINT' ? 130 : 143
  void cleanup().catch(error => { console.error(error); process.exitCode = 1 })
})

try {
  console.log(`Test server: ${env.BASE_URL} (temporary database)`)
  const server = start(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'])
  let exited = false
  void server.done.then(() => { exited = true }, () => { exited = true })
  const deadline = Date.now() + 120_000
  let ready = false
  while (!stopping && !exited && Date.now() < deadline) {
    try {
      const response = await fetch(`${env.BASE_URL}/api/me`, {signal: AbortSignal.timeout(1000)})
      if (response.ok) { ready = true; break }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (!ready) throw new Error(exited ? 'Test server exited early' : 'Test server was not ready within 120 seconds')
  for (const name of ordered) {
    if (stopping) break
    console.log(`\nRunning ${name}`)
    const code = await start(process.execPath, [npmCli, 'run', name]).done
    if (code) { process.exitCode = code; break }
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await cleanup()
}
