import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {mkdtemp} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {sleep} from './integration-server.mjs'

export async function appProcess(t, extra = {}) {
  const listener = createServer()
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  const directory = await mkdtemp(join(tmpdir(), 'pointhere-process-'))
  let child, output = ''
  const base = `http://127.0.0.1:${port}`
  async function stop() {
    if (!child || child.exitCode !== null) return
    const closed = new Promise(resolve => child.once('close', resolve))
    child.kill(); await closed
  }
  t.after(stop)
  async function start() {
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {cwd: new URL('../../', import.meta.url),
      env: {...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'production', DATABASE_FILE: join(directory, 'test.db'),
        TRUST_PROXY: '', PUBLIC_BASE_URL: '', ...extra}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']})
    child.stdout.on('data', d => { output += d }); child.stderr.on('data', d => { output += d })
    const until = Date.now() + 30000
    while (Date.now() < until) {
      if (child.exitCode !== null) throw new Error(`App exited ${child.exitCode}: ${output}`)
      try { if ((await fetch(`${base}/api/health`, {signal: AbortSignal.timeout(500)})).ok) return } catch {}
      await sleep(50)
    }
    throw new Error('App start timeout')
  }
  await start()
  return {base, port, directory, start, stop, get child() { return child }, get output() { return output }}
}
