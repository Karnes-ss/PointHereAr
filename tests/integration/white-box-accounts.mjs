import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createAccounts, SESSION_MAX_AGE} from '../../server/accounts.js'
import {clock} from '../helpers/white-box.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'white-box-accounts-'))
  const path = join(directory, 'test.db')
  const accounts = createAccounts(path), db = new DatabaseSync(path)
  t.after(async () => { accounts.close(); db.close(); await rm(directory, {recursive: true, force: true}) })
  return {accounts, db}
}
const password = 'OriginalPassword2026'

for (const mutation of ['disable', 'delete', 'replaceHash']) test(`WC01/${mutation}: login rechecks account after asynchronous password verification`, async t => {
  const {accounts, db} = await fixture(t)
  const user = await accounts.register('alice', password)
  await accounts.register('other', 'DifferentPassword2026')
  const pending = accounts.login('alice', password, 'A')
  const check = assert.rejects(pending, {status: mutation === 'disable' ? 403 : 401})
  if (mutation === 'disable') accounts.setDisabled('alice', true)
  if (mutation === 'delete') accounts.deleteById(accounts.userFor(user.token).id)
  if (mutation === 'replaceHash') db.exec("UPDATE users SET password_hash=(SELECT password_hash FROM users WHERE username='other') WHERE username='alice'")
  await check
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions JOIN users ON users.id=sessions.user_id WHERE username='alice'").get().n, mutation === 'replaceHash' ? 1 : 0)
})

for (const action of ['changePassword', 'deleteAccount']) test(`WC02/${action}: revoked session cannot finish an in-flight password operation`, async t => {
  const {accounts} = await fixture(t)
  const {token} = await accounts.register('alice', password)
  const operation = action === 'changePassword' ? accounts.changePassword(token, password, 'Replacement2026', 'A') : accounts.deleteAccount(token, password, 'A')
  const check = assert.rejects(operation, {status: 401})
  accounts.logout(token)
  await check
  assert.equal((await accounts.login('alice', password, 'B')).user.username, 'alice')
})

test('WC03: forced session insertion failure rolls back registration and password changes', async t => {
  const {accounts, db} = await fixture(t)
  const original = await accounts.register('alice', password)
  db.exec("CREATE TRIGGER fail_session BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'injected session failure'); END")
  await assert.rejects(accounts.register('newuser', password), /injected session failure/)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username='newuser'").get().n, 0)
  await assert.rejects(accounts.changePassword(original.token, password, 'Replacement2026', 'A'), /injected session failure/)
  assert.equal(accounts.userFor(original.token).username, 'alice', 'Deleting old sessions must roll back too')
  db.exec('DROP TRIGGER fail_session')
  assert.equal((await accounts.login('alice', password, 'B')).user.username, 'alice')
  await assert.rejects(accounts.login('alice', 'Replacement2026', 'C'), {status: 401})
})

test('WC04: login lock equality, address isolation and expired session cleanup', async t => {
  const time = clock(t)
  const {accounts, db} = await fixture(t)
  const first = await accounts.register('alice', password)
  for (let i = 0; i < 5; i++) await assert.rejects(accounts.login('alice', 'wrong', 'A'), {status: 401})
  await assert.rejects(accounts.login('alice', password, 'A'), {status: 429})
  assert.ok((await accounts.login('alice', password, 'B')).token)
  time.set(1599999)
  await assert.rejects(accounts.login('alice', password, 'A'), {status: 429})
  time.set(1600000)
  assert.ok((await accounts.login('alice', password, 'A')).token)
  time.set(1000000 + SESSION_MAX_AGE * 1000 - 1)
  assert.ok(accounts.userFor(first.token))
  time.set(time.now() + 1)
  assert.equal(accounts.userFor(first.token), null)
  const cleanup = [...time.timers.values()].find(timer => timer.delay === 3600000).fn
  cleanup()
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1, 'Only the later session survives')
  time.set(time.now() + 600000); cleanup()
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0)
  cleanup(); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0)
})
