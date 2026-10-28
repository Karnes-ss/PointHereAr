// Accounts for the helper side: username and password only, stored in SQLite (Node's built-in driver).
// Passwords are salted scrypt hashes; sessions are random tokens kept in an httpOnly cookie, stored here as SHA-256 hashes.
import {DatabaseSync} from 'node:sqlite'
import {createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {dirname} from 'node:path'
import {promisify} from 'node:util'

const scryptAsync = promisify(scrypt)
const SCRYPT = {N: 16384, r: 8, p: 1, keylen: 64}
const SESSION_DAYS = 30
const MAX_FAILURES = 5
const LOCK_MS = 10 * 60_000
export const SESSION_COOKIE = 'ph_session'
export const SESSION_MAX_AGE = SESSION_DAYS * 24 * 60 * 60

export class AccountError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

const sha256 = value => createHash('sha256').update(value).digest('hex')

async function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = await scryptAsync(password, salt, SCRYPT.keylen, {N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p})
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), hash.toString('base64url')].join('$')
}

async function verifyPassword(password, stored) {
  const [kind, N, r, p, salt, hash] = stored.split('$')
  if (kind !== 'scrypt') return false
  const expected = Buffer.from(hash, 'base64url')
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64url'), expected.length, {N: Number(N), r: Number(r), p: Number(p)})
  return timingSafeEqual(actual, expected)
}

export function validateCredentials(username, password) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9]{4,20}$/.test(username)) throw new AccountError(400, '用户名要 4–20 位字母或数字')
  if (typeof password !== 'string' || password.length < 8) throw new AccountError(400, '密码至少 8 位')
  if (password.length > 128) throw new AccountError(400, '密码最多 128 位')
}

export function createAccounts(file) {
  mkdirSync(dirname(file), {recursive: true})
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
  `)
  const findUser = db.prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
  const insertUser = db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
  const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
  const findSession = db.prepare('SELECT users.id, users.username FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?')
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?')
  const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?')
  // Spend the same scrypt time on unknown usernames, so timing does not reveal which names exist
  const dummyHash = hashPassword(randomBytes(12).toString('hex'))
  const failures = new Map()

  function startSession(userId) {
    const token = randomBytes(32).toString('base64url')
    insertSession.run(sha256(token), userId, Date.now() + SESSION_MAX_AGE * 1000)
    return token
  }

  setInterval(() => {
    deleteExpired.run(Date.now())
    for (const [key, entry] of failures) if (entry.until < Date.now() && entry.count < MAX_FAILURES) failures.delete(key)
  }, 60 * 60_000).unref()

  return {
    async register(username, password) {
      validateCredentials(username, password)
      if (findUser.get(username)) throw new AccountError(409, '这个用户名已经有人用了')
      const passwordHash = await hashPassword(password)
      let result
      try { result = insertUser.run(username, passwordHash, Date.now()) }
      catch { throw new AccountError(409, '这个用户名已经有人用了') }
      return {user: {username}, token: startSession(Number(result.lastInsertRowid))}
    },

    async login(username, password, address) {
      const key = `${address}|${String(username).toLowerCase()}`
      const entry = failures.get(key)
      if (entry && entry.count >= MAX_FAILURES && entry.until > Date.now()) throw new AccountError(429, '输错次数太多，请 10 分钟后再试')
      const user = typeof username === 'string' ? findUser.get(username) : null
      const ok = typeof password === 'string' && password.length <= 128
        && (user ? await verifyPassword(password, user.password_hash) : (await verifyPassword(password, await dummyHash), false))
      if (!ok) {
        const next = entry && entry.until > Date.now() ? entry.count + 1 : 1
        failures.set(key, {count: next, until: Date.now() + LOCK_MS})
        throw new AccountError(401, next >= MAX_FAILURES ? '输错次数太多，请 10 分钟后再试' : '用户名或密码不对')
      }
      failures.delete(key)
      return {user: {username: user.username}, token: startSession(user.id)}
    },

    logout(token) {
      if (token) deleteSession.run(sha256(token))
    },

    userFor(token) {
      if (!token) return null
      const row = findSession.get(sha256(token), Date.now())
      return row ? {id: row.id, username: row.username} : null
    },
  }
}

export function sessionToken(cookieHeader) {
  for (const part of String(cookieHeader || '').split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === SESSION_COOKIE) return decodeURIComponent(value.join('='))
  }
  return null
}

export function sessionCookie(token, secure) {
  const attributes = [`${SESSION_COOKIE}=${token ? encodeURIComponent(token) : ''}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${token ? SESSION_MAX_AGE : 0}`]
  if (secure) attributes.push('Secure')
  return attributes.join('; ')
}
