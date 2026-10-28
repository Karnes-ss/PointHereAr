// Test accounts: only the room initiator must be signed in, so every browser or socket test registers a fresh user
const defaultBase = process.env.BASE_URL || 'http://localhost:5173'

export function testUser() {
  return {username: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 20), password: 'test-password-1'}
}

// For raw WebSocket tests: returns the "name=value" cookie to send in the upgrade request
export async function registerCookie(base = defaultBase) {
  const user = testUser()
  const response = await fetch(`${base.replace(/^ws/, 'http')}/api/register`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(user)})
  if (!response.ok) throw new Error(`Registering a test user failed: ${response.status} ${await response.text()}`)
  return {user, cookie: response.headers.get('set-cookie').split(';')[0]}
}

// For browser tests: the request context shares cookies with every page in the browser context
export async function signInContext(context, base = defaultBase) {
  const user = testUser()
  const response = await context.request.post(`${base}/api/register`, {data: user})
  if (!response.ok()) throw new Error(`Registering a test user failed: ${response.status()} ${await response.text()}`)
  return user
}
