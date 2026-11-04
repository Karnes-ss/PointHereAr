import {useEffect, useRef, useState} from 'react'
import Head from 'next/head'
import {currentUser, logout, passwordUrl, type User} from '@/lib/session'
import styles from './admin.module.css'

type AccountRow = {username: string, role: 'user' | 'admin', createdAt: number, disabledAt: number | null, lastLoginAt: number | null}
type RoomRow = {code: string, ownerName: string, status: string, createdAt: number, phoneOnline: boolean, viewersOnline: number, viewerCount: number}
type TemporaryPassword = {username: string, temporaryPassword: string, expiresAt: number}

function dateText(value: number | null) {
  return value ? new Date(value).toLocaleString('zh-CN', {hour12: false}) : '暂无'
}

export default function AdminPage() {
  const [user, setUser] = useState<User | null>(null)
  const [tab, setTab] = useState<'users' | 'rooms'>('users')
  const [users, setUsers] = useState<AccountRow[]>([])
  const [rooms, setRooms] = useState<RoomRow[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [temporary, setTemporary] = useState<TemporaryPassword | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const requestVersion = useRef(0)

  async function request(path: string, method = 'GET') {
    let response: Response
    try {
      response = await fetch(path, {method, cache: 'no-store', ...(method === 'POST' ? {headers: {'Content-Type': 'application/json'}, body: '{}'} : {})})
    } catch { throw new Error('网络连不上，请检查网络后再试') }
    let result
    try { result = await response.json() }
    catch { throw new Error('服务器没能返回结果，请稍后再试') }
    if (!response.ok) {
      if (response.status === 403) {
        const found = await currentUser()
        location.replace(found?.mustChangePassword ? passwordUrl('/admin') : '/')
      }
      throw new Error(result.error || '没能完成，请稍后再试')
    }
    return result
  }

  async function refresh(selected = tab) {
    const version = ++requestVersion.current
    setLoading(true); setError('')
    try {
      const result = await request(`/api/admin/${selected}`)
      if (version !== requestVersion.current) return
      if (selected === 'users') setUsers(result.users)
      else setRooms(result.rooms)
    } catch (error) {
      if (version === requestVersion.current) setError(error instanceof Error ? error.message : '网络连不上，请检查网络后再试')
    } finally {
      if (version === requestVersion.current) setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    currentUser().then(found => {
      if (!active) return
      if (found?.mustChangePassword) return location.replace(passwordUrl('/admin'))
      if (found?.role !== 'admin') return location.replace('/')
      setUser(found)
    })
    return () => { active = false; requestVersion.current++ }
  }, [])

  useEffect(() => {
    if (user) void refresh(tab)
    // Requests are keyed by the selected tab; stale responses cannot replace the active table.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, tab])

  useEffect(() => {
    if (!temporary) return
    const previous = document.activeElement as HTMLElement | null
    closeButton.current?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTemporary(null)
      if (event.key === 'Tab') { event.preventDefault(); closeButton.current?.focus() }
    }
    document.addEventListener('keydown', keydown)
    return () => { document.removeEventListener('keydown', keydown); previous?.focus() }
  }, [temporary])

  async function accountAction(account: AccountRow, action: 'disable' | 'enable' | 'reset-password') {
    setBusy(account.username); setError(''); setMessage('')
    try {
      const result = await request(`/api/admin/users/${encodeURIComponent(account.username)}/${action}`, 'POST')
      if (action === 'reset-password') {
        setTemporary({username: account.username, temporaryPassword: result.temporaryPassword, expiresAt: result.expiresAt})
      } else {
        setMessage(`${account.username}${action === 'disable' ? '已停用' : '已启用'}`)
        await refresh('users')
      }
    } catch (error) { setError(error instanceof Error ? error.message : '没能完成，请稍后再试') }
    finally { setBusy(null) }
  }

  async function endRoom(room: RoomRow) {
    setBusy(room.code); setError(''); setMessage('')
    try {
      await request(`/api/admin/rooms/${encodeURIComponent(room.code)}/end`, 'POST')
      setMessage(`房间 ${room.code} 已结束`)
      await refresh('rooms')
    } catch (error) { setError(error instanceof Error ? error.message : '没能结束房间，请稍后再试') }
    finally { setBusy(null) }
  }

  const signOut = async () => { await logout(); location.href = '/' }

  return <>
    <Head><title>管理后台 · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className={`site-nav ${styles.nav}`}><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a>{user && <span className="who"><span title={user.username}>{user.username}</span><button type="button" className="nav-button" onClick={signOut}>退出登录</button></span>}</header>
    <main className={styles.main}>
      <div className={styles.heading}><div><h1>管理后台</h1><p>管理账号和房间状态。</p></div>{user && <button type="button" className="secondary" onClick={() => void refresh()} disabled={loading || !!busy}>刷新列表</button>}</div>
      {!user ? <p role="status">正在确认管理员身份…</p> : <>
        <div className={styles.tabs} role="tablist" aria-label="管理内容">
          <button type="button" id="users-tab" role="tab" aria-selected={tab === 'users'} aria-controls="users-panel" onClick={() => setTab('users')} disabled={!!busy}>用户</button>
          <button type="button" id="rooms-tab" role="tab" aria-selected={tab === 'rooms'} aria-controls="rooms-panel" onClick={() => setTab('rooms')} disabled={!!busy}>房间</button>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {message && <p className={styles.notice} role="status">{message}</p>}
        {loading && <p className={styles.notice} role="status">正在更新列表…</p>}
        {tab === 'users' ? <section id="users-panel" role="tabpanel" aria-labelledby="users-tab" aria-busy={loading}>
          <div className={styles.tableWrap}><table className={styles.table}><caption className={styles.caption}>用户账号</caption><thead><tr><th scope="col">用户名</th><th scope="col">身份</th><th scope="col">注册时间</th><th scope="col">最近登录</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead><tbody>
            {users.map(account => <tr key={account.username}><th scope="row">{account.username}</th><td>{account.role === 'admin' ? '管理员' : '用户'}</td><td>{dateText(account.createdAt)}</td><td>{dateText(account.lastLoginAt)}</td><td>{account.disabledAt ? '已停用' : '正常'}</td><td><div className={styles.actions}><button type="button" className="secondary" disabled={!!busy} aria-label={`${account.disabledAt ? '启用' : '停用'} ${account.username}`} onClick={() => void accountAction(account, account.disabledAt ? 'enable' : 'disable')}>{account.disabledAt ? '启用' : '停用'}</button><button type="button" className="secondary" disabled={!!busy} aria-label={`重置密码 ${account.username}`} onClick={() => void accountAction(account, 'reset-password')}>重置密码</button></div></td></tr>)}
            {!users.length && !loading && <tr><td colSpan={6}>还没有用户</td></tr>}
          </tbody></table></div>
        </section> : <section id="rooms-panel" role="tabpanel" aria-labelledby="rooms-tab" aria-busy={loading}>
          <div className={styles.tableWrap}><table className={styles.table}><caption className={styles.caption}>房间状态</caption><thead><tr><th scope="col">房间码</th><th scope="col">发起者</th><th scope="col">状态</th><th scope="col">创建时间</th><th scope="col">拍现场的一方</th><th scope="col">观看者</th><th scope="col">操作</th></tr></thead><tbody>
            {rooms.map(room => <tr key={room.code}><th scope="row">{room.code}</th><td>{room.ownerName}</td><td>{room.status}</td><td>{dateText(room.createdAt)}</td><td>{room.phoneOnline ? '在线' : '未在线'}</td><td>在线 {room.viewersOnline} / 共 {room.viewerCount}</td><td><button type="button" className="secondary" disabled={!!busy} aria-label={`结束房间 ${room.code}`} onClick={() => void endRoom(room)}>结束房间</button></td></tr>)}
            {!rooms.length && !loading && <tr><td colSpan={7}>现在没有房间</td></tr>}
          </tbody></table></div>
        </section>}
      </>}
    </main>
    {temporary && <div className={styles.scrim} onClick={event => { if (event.target === event.currentTarget) setTemporary(null) }}><section className={`glass thick ${styles.passwordSheet}`} role="dialog" aria-modal="true" aria-labelledby="temporary-title">
      <h2 id="temporary-title">{temporary.username} 的临时密码</h2>
      <p>请当面或私信告诉用户，关掉后无法再查看</p>
      <p className={styles.password} aria-label="临时密码">{temporary.temporaryPassword}</p>
      <p className={styles.expires}>有效期至 {dateText(temporary.expiresAt)}，只能登录一次。用户登录后需要设置新密码。</p>
      <button ref={closeButton} type="button" className="primary" onClick={() => setTemporary(null)}>关闭</button>
    </section></div>}
  </>
}
