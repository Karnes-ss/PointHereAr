import {AccountError, sessionCookie, sessionToken} from './accounts.js'
import {clientAddress, isSecure} from './client-address.js'
import {END} from '../src/protocol.js'

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers})
  res.end(JSON.stringify(body))
}

async function readJson(req) {
  if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new AccountError(415, '请求格式不对')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 4096) throw new AccountError(413, '请求内容太长')
    chunks.push(chunk)
  }
  let body
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }
  catch { throw new AccountError(400, '请求格式不对') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AccountError(400, '请求格式不对')
  return body
}

const publicUser = user => user && {username: user.username, role: user.role}

export function createApiHandler({accounts, roomServer, publicOrigin = null}) {
  return async function handleApi(req, res, pathname = new URL(req.url, 'http://localhost').pathname) {
    const token = sessionToken(req.headers.cookie)
    const secure = isSecure(req)
    function allowed() {
      const user = accounts.userFor(token)
      if (user?.mustChangePassword && !['/api/me', '/api/logout', '/api/password'].includes(pathname)) throw new AccountError(403, '请先设置新密码')
      return user
    }
    function admin() {
      const user = allowed()
      if (!user || user.role !== 'admin') throw new AccountError(403, '没有管理权限')
      return user
    }
    function authenticated(result, status = 200) {
      return sendJson(res, status, {user: result.user, mustChangePassword: !!result.mustChangePassword}, {'Set-Cookie': sessionCookie(result.token, secure)})
    }
    // Liveness for the container health check and the deployment monitor; no session involved
    if (pathname === '/api/health') return sendJson(res, 200, {ok: true})
    try {
      allowed()
      if (pathname === '/api/me' && req.method === 'GET') {
        const user = allowed()
        return sendJson(res, 200, {user: publicUser(user), mustChangePassword: !!user?.mustChangePassword})
      }
      if (pathname === '/api/share-origin' && req.method === 'GET') return sendJson(res, 200, {origin: publicOrigin})
      if (pathname.startsWith('/api/admin/')) {
        admin()
        if (pathname === '/api/admin/users' && req.method === 'GET') return sendJson(res, 200, {users: accounts.listUsers()})
        if (pathname === '/api/admin/rooms' && req.method === 'GET') return sendJson(res, 200, {rooms: roomServer.listRooms()})
        if (req.method !== 'POST') return sendJson(res, 405, {error: '不支持这个请求方式'})
        await readJson(req)
        // Recheck after reading the body: the actor may have been disabled or reset meanwhile.
        admin()
        const userAction = pathname.match(/^\/api\/admin\/users\/([^/]+)\/(disable|enable|reset-password)$/)
        if (userAction) {
          let username
          try { username = decodeURIComponent(userAction[1]) } catch { throw new AccountError(400, '请求格式不对') }
          if (userAction[2] === 'reset-password') return sendJson(res, 200, await accounts.resetPassword(username, admin))
          accounts.setDisabled(username, userAction[2] === 'disable')
          return sendJson(res, 200, {ok: true})
        }
        const endRoom = pathname.match(/^\/api\/admin\/rooms\/([A-Z2-9]{6})\/end$/)
        if (endRoom) {
          if (!roomServer.endRoom(endRoom[1], '管理员已结束这个房间')) throw new AccountError(404, '这个房间已经结束了')
          return sendJson(res, 200, {ok: true})
        }
        return sendJson(res, 404, {error: '找不到这个接口'})
      }
      if (pathname === '/api/rooms/mine') {
        if (req.method !== 'GET') return sendJson(res, 405, {error: '不支持这个请求方式'})
        const user = allowed()
        if (!user) throw new AccountError(401, '请先登录')
        return sendJson(res, 200, {rooms: roomServer.roomsCreatedBy(user.id)})
      }
      const endOwn = pathname.match(/^\/api\/rooms\/([A-Z2-9]{6})\/end$/)
      if (endOwn) {
        if (req.method !== 'POST') return sendJson(res, 405, {error: '不支持这个请求方式'})
        await readJson(req)
        const user = allowed()
        if (!user) throw new AccountError(401, '请先登录')
        if (!roomServer.endRoomBy(endOwn[1], user.id)) throw new AccountError(404, '找不到这个房间，可能已经结束了')
        return sendJson(res, 200, {ok: true})
      }
      if (!['/api/register', '/api/login', '/api/logout', '/api/password', '/api/account/password', '/api/account/delete'].includes(pathname)) return sendJson(res, 404, {error: '找不到这个接口'})
      if (req.method !== 'POST') return sendJson(res, 405, {error: '不支持这个请求方式'})
      const body = await readJson(req)
      allowed()
      if (pathname === '/api/logout') {
        accounts.logout(token)
        return sendJson(res, 200, {ok: true}, {'Set-Cookie': sessionCookie(null, secure)})
      }
      if (pathname === '/api/password') return authenticated(await accounts.setPassword(token, body.newPassword))
      if (pathname === '/api/account/password') {
        return authenticated(await accounts.changePassword(token, body.currentPassword, body.newPassword, clientAddress(req)))
      }
      if (pathname === '/api/account/delete') {
        const {userId} = await accounts.deleteAccount(token, body.password, clientAddress(req))
        roomServer.endRoomsCreatedBy(userId, END.ACCOUNT_DELETED)
        return sendJson(res, 200, {ok: true}, {'Set-Cookie': sessionCookie(null, secure)})
      }
      if (pathname === '/api/register') return authenticated(await accounts.register(body.username, body.password), 201)
      return authenticated(await accounts.login(body.username, body.password, clientAddress(req)))
    } catch (error) {
      if (error instanceof AccountError) return sendJson(res, error.status, {error: error.message})
      console.error(error)
      return sendJson(res, 500, {error: '服务器出了点问题，请稍后再试'})
    }
  }
}
