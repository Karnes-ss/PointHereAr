// Accounts for room initiators and administrators: username and password only, stored in SQLite (Node's built-in driver).
// Passwords are salted scrypt hashes; sessions are random tokens kept in an httpOnly cookie, stored here as SHA-256 hashes.
import {DatabaseSync} from 'node:sqlite'
import {createHash, randomBytes, randomInt, scrypt, timingSafeEqual} from 'node:crypto'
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
  if (typeof username !== 'string' || !/^[A-Za-z0-9]{4,20}$/.test(username)) throw new AccountError(400, 'Username must be 4–20 letters or digits')
  if (typeof password !== 'string' || password.length < 8) throw new AccountError(400, 'Password must be at least 8 characters')
  if (password.length > 128) throw new AccountError(400, 'Password can be at most 128 characters')
}

export function createAccounts(file) {
  mkdirSync(dirname(file), {recursive: true})
  const db = new DatabaseSync(file)
  const temporaryLifetime = Number(process.env.TEMP_PASSWORD_TTL_MS || 24 * 60 * 60_000)
  if (!Number.isSafeInteger(temporaryLifetime) || temporaryLifetime < 1) throw new Error('TEMP_PASSWORD_TTL_MS 必须是正整数')
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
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
  // Additive migrations preserve existing users, hashes and sessions.
  function migrate(table, columns) {
    const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name))
    for (const [name, declaration] of Object.entries(columns)) if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`)
  }
  migrate('users', {role: "TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'))", disabled_at: 'INTEGER', last_login_at: 'INTEGER', must_change_password: 'INTEGER NOT NULL DEFAULT 0', temporary_expires_at: 'INTEGER', temporary_used_at: 'INTEGER'})
  migrate('sessions', {restricted: 'INTEGER NOT NULL DEFAULT 0'})
  const findUser = db.prepare('SELECT * FROM users WHERE username = ?')
  const insertUser = db.prepare('INSERT INTO users (username, password_hash, created_at, role, last_login_at) VALUES (?, ?, ?, ?, ?)')
  const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, restricted) VALUES (?, ?, ?, ?)')
  const findSession = db.prepare('SELECT users.*, sessions.restricted FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.disabled_at IS NULL')
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?')
  const deleteSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?')
  const deleteUser = db.prepare('DELETE FROM users WHERE id = ?')
  const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?')
  const claimLogin = db.prepare('UPDATE users SET last_login_at = ?, temporary_used_at = CASE WHEN must_change_password = 1 THEN ? ELSE temporary_used_at END WHERE id = ? AND password_hash = ? AND disabled_at IS NULL AND (must_change_password = 0 OR (temporary_used_at IS NULL AND temporary_expires_at > ?))')
  const dummyHash = hashPassword(randomBytes(12).toString('hex'))
  const failures = new Map()
  const publicUser = row => ({username: row.username, role: row.role})

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = action(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function startSession(userId, restricted = false) {
    const token = randomBytes(32).toString('base64url')
    insertSession.run(sha256(token), userId, Date.now() + SESSION_MAX_AGE * 1000, Number(restricted))
    return token
  }
  function requireUser(username) {
    const user = findUser.get(username)
    if (!user) throw new AccountError(404, 'Account not found')
    return user
  }
  function unlocked(key) {
    const entry = failures.get(key)
    if (entry && entry.count >= MAX_FAILURES && entry.until > Date.now()) throw new AccountError(429, 'Too many attempts. Please try again in 10 minutes')
  }
  function failedLogin(key) {
    const entry = failures.get(key)
    const next = entry && entry.until > Date.now() ? entry.count + 1 : 1
    failures.set(key, {count: next, until: Date.now() + LOCK_MS})
    throw new AccountError(401, next >= MAX_FAILURES ? 'Too many attempts. Please try again in 10 minutes' : 'Wrong username or password')
  }
  function normalSession(token) {
    const user = token && findSession.get(sha256(token), Date.now())
    if (!user) throw new AccountError(401, 'Please sign in first')
    if (user.restricted || user.must_change_password) throw new AccountError(403, 'Please set a new password first')
    return user
  }
  function unchangedSession(token, before) {
    const current = normalSession(token)
    if (current.password_hash !== before.password_hash) throw new AccountError(401, 'Your session expired. Please sign in again')
    return current
  }
  async function verifyCurrentPassword(token, password, address) {
    const before = normalSession(token)
    const key = `${address}|${before.username.toLowerCase()}`
    unlocked(key)
    const ok = typeof password === 'string' && password.length <= 128 && await verifyPassword(password, before.password_hash)
    unlocked(key)
    const user = unchangedSession(token, before)
    if (!ok) return failedLogin(key)
    return {user, key}
  }
  function deleteById(userId) { return deleteUser.run(userId).changes === 1 }
  const cleanup = setInterval(() => {
    deleteExpired.run(Date.now())
    for (const [key, entry] of failures) if (entry.until <= Date.now()) failures.delete(key)
  }, 60 * 60_000).unref()

  return {
    async register(username, password) {
      validateCredentials(username, password)
      if (findUser.get(username)) throw new AccountError(409, 'That username is taken')
      const passwordHash = await hashPassword(password)
      return transaction(() => {
        let result
        try { result = insertUser.run(username, passwordHash, Date.now(), 'user', Date.now()) }
        catch (error) {
          if (error.code === 'ERR_SQLITE_ERROR' && error.errcode === 2067) throw new AccountError(409, 'That username is taken')
          throw error
        }
        return {user: {username, role: 'user'}, token: startSession(Number(result.lastInsertRowid)), mustChangePassword: false}
      })
    },
    async createAdmin(username, password) {
      validateCredentials(username, password)
      if (findUser.get(username)) throw new AccountError(409, 'That username is taken')
      const passwordHash = await hashPassword(password)
      try { insertUser.run(username, passwordHash, Date.now(), 'admin', null) }
      catch (error) {
        if (error.code === 'ERR_SQLITE_ERROR' && error.errcode === 2067) throw new AccountError(409, 'That username is taken')
        throw error
      }
      return {username, role: 'admin'}
    },
    async login(username, password, address) {
      const key = `${address}|${String(username).toLowerCase()}`
      unlocked(key)
      const user = typeof username === 'string' ? findUser.get(username) : null
      const ok = typeof password === 'string' && password.length <= 128
        && (user ? await verifyPassword(password, user.password_hash) : (await verifyPassword(password, await dummyHash), false))
      unlocked(key)
      if (!ok) return failedLogin(key)
      return transaction(() => {
        const current = findUser.get(user.username)
        if (!current || current.password_hash !== user.password_hash) return failedLogin(key)
        if (current.disabled_at !== null) throw new AccountError(403, 'This account is disabled. Please contact an admin')
        const now = Date.now()
        if (current.must_change_password && (current.temporary_used_at !== null || current.temporary_expires_at <= now)) throw new AccountError(401, 'The temporary password expired. Ask an admin for a new one')
        if (claimLogin.run(now, now, user.id, user.password_hash, now).changes !== 1) throw new AccountError(401, 'Wrong username or password')
        failures.delete(key)
        return {user: publicUser(current), token: startSession(user.id, !!current.must_change_password), mustChangePassword: !!current.must_change_password}
      })
    },
    logout(token) { if (token) deleteSession.run(sha256(token)) },
    userFor(token) {
      if (!token) return null
      const row = findSession.get(sha256(token), Date.now())
      return row ? {id: row.id, ...publicUser(row), mustChangePassword: !!(row.restricted || row.must_change_password)} : null
    },
    listUsers() {
      return db.prepare('SELECT username, role, created_at, disabled_at, last_login_at FROM users ORDER BY created_at DESC, id DESC').all().map(row => ({username: row.username, role: row.role, createdAt: row.created_at, disabledAt: row.disabled_at, lastLoginAt: row.last_login_at}))
    },
    setDisabled(username, disabled) {
      const user = requireUser(username)
      transaction(() => {
        db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(disabled ? Date.now() : null, user.id)
        if (disabled) deleteSessions.run(user.id)
      })
    },
    async resetPassword(username, authorize = () => {}) {
      requireUser(username)
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
      const temporaryPassword = Array.from({length: 12}, () => alphabet[randomInt(alphabet.length)]).join('')
      const passwordHash = await hashPassword(temporaryPassword)
      authorize()
      const expiresAt = Date.now() + temporaryLifetime
      transaction(() => {
        const user = requireUser(username)
        db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, temporary_expires_at = ?, temporary_used_at = NULL WHERE id = ?').run(passwordHash, expiresAt, user.id)
        deleteSessions.run(user.id)
      })
      return {temporaryPassword, expiresAt}
    },
    async setPassword(token, newPassword) {
      validateCredentials('validName', newPassword)
      const before = token && findSession.get(sha256(token), Date.now())
      if (!before) throw new AccountError(401, 'Please sign in first')
      if (!before.restricted || !before.must_change_password) throw new AccountError(403, 'This account doesn’t need a new password')
      if (await verifyPassword(newPassword, before.password_hash)) throw new AccountError(400, 'The new password must differ from the temporary one')
      const passwordHash = await hashPassword(newPassword)
      return transaction(() => {
        const current = findSession.get(sha256(token), Date.now())
        if (!current || current.password_hash !== before.password_hash || !current.restricted || !current.must_change_password) throw new AccountError(401, 'Your session expired. Please sign in again')
        db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, temporary_expires_at = NULL, temporary_used_at = NULL WHERE id = ?').run(passwordHash, current.id)
        deleteSessions.run(current.id)
        return {user: publicUser(current), token: startSession(current.id), mustChangePassword: false}
      })
    },
    async changePassword(token, currentPassword, newPassword, address) {
      const {user, key} = await verifyCurrentPassword(token, currentPassword, address)
      validateCredentials(user.username, newPassword)
      if (await verifyPassword(newPassword, user.password_hash)) throw new AccountError(400, 'The new password must differ from the current one')
      const passwordHash = await hashPassword(newPassword)
      return transaction(() => {
        unlocked(key)
        const current = unchangedSession(token, user)
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, current.id)
        deleteSessions.run(current.id)
        failures.delete(key)
        return {user: publicUser(current), token: startSession(current.id), mustChangePassword: false}
      })
    },
    async deleteAccount(token, password, address) {
      const {user, key} = await verifyCurrentPassword(token, password, address)
      return transaction(() => {
        unlocked(key)
        const current = unchangedSession(token, user)
        if (current.role === 'admin') throw new AccountError(403, 'Admin accounts must be removed by another admin')
        deleteById(current.id)
        failures.delete(key)
        return {userId: current.id}
      })
    },
    deleteById,
    close() { clearInterval(cleanup); db.close() },
  }
}

export function sessionToken(cookieHeader) {
  for (const part of String(cookieHeader || '').split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === SESSION_COOKIE) {
      try { return decodeURIComponent(value.join('=')) } catch { return null }
    }
  }
  return null
}

export function sessionCookie(token, secure) {
  const attributes = [`${SESSION_COOKIE}=${token ? encodeURIComponent(token) : ''}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${token ? SESSION_MAX_AGE : 0}`]
  if (secure) attributes.push('Secure')
  return attributes.join('; ')
}
