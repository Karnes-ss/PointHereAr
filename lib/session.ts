// Account calls for the pages; the session itself is an httpOnly cookie the server sets
export type User = {username: string, role?: 'user' | 'admin', mustChangePassword?: boolean}

async function post(path: string, body?: unknown): Promise<{ok?: boolean, user?: User | null, mustChangePassword?: boolean, error?: string}> {
  let response: Response
  try {
    response = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body ?? {})})
  } catch {
    return {error: 'Can’t reach the network. Check your connection and try again'}
  }
  return response.json().catch(() => ({error: 'Something went wrong on the server. Please try again later'}))
}

export async function currentUser(): Promise<User | null> {
  try {
    const response = await fetch('/api/me', {cache: 'no-store'})
    const result = await response.json()
    return result.user ? {...result.user, mustChangePassword: Boolean(result.mustChangePassword)} : null
  } catch {
    return null
  }
}

export const login = (username: string, password: string) => post('/api/login', {username, password})
export const register = (username: string, password: string) => post('/api/register', {username, password})
export const logout = () => post('/api/logout')
export const setPassword = (newPassword: string) => post('/api/password', {newPassword})
export const changePassword = (currentPassword: string, newPassword: string) => post('/api/account/password', {currentPassword, newPassword})
export const deleteAccount = (password: string) => post('/api/account/delete', {password})

// Only same-site paths, so a crafted link cannot send people elsewhere after they sign in
export function safeNext(value: unknown, fallback = '/') {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(value)) return fallback
  const base = 'https://pointhere.invalid'
  try {
    return new URL(value, base).origin === base ? value : fallback
  } catch {
    return fallback
  }
}

export const loginUrl = (next: string) => `/login?next=${encodeURIComponent(next)}`
export const passwordUrl = (next: string) => `/set-password?next=${encodeURIComponent(safeNext(next))}`
