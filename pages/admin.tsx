import {useEffect, useRef, useState} from 'react'
import Head from 'next/head'
import {currentUser, logout, passwordUrl, type User} from '@/lib/session'
import styles from './admin.module.css'

type AccountRow = {username: string, role: 'user' | 'admin', createdAt: number, disabledAt: number | null, lastLoginAt: number | null}
type RoomRow = {code: string, ownerName: string, status: string, createdAt: number, phoneOnline: boolean, viewersOnline: number, viewerCount: number}
type TemporaryPassword = {username: string, temporaryPassword: string, expiresAt: number}

function dateText(value: number | null) {
  return value ? new Date(value).toLocaleString('en-GB', {hour12: false}) : 'None'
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
    } catch { throw new Error('Can’t reach the network. Check your connection and try again') }
    let result
    try { result = await response.json() }
    catch { throw new Error('The server didn’t respond. Please try again later') }
    if (!response.ok) {
      if (response.status === 403) {
        const found = await currentUser()
        location.replace(found?.mustChangePassword ? passwordUrl('/admin') : '/')
      }
      throw new Error(result.error || 'Couldn’t finish. Please try again later')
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
      if (version === requestVersion.current) setError(error instanceof Error ? error.message : 'Can’t reach the network. Check your connection and try again')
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
        setMessage(`${account.username} ${action === 'disable' ? 'disabled' : 'enabled'}`)
        await refresh('users')
      }
    } catch (error) { setError(error instanceof Error ? error.message : 'Couldn’t finish. Please try again later') }
    finally { setBusy(null) }
  }

  async function endRoom(room: RoomRow) {
    setBusy(room.code); setError(''); setMessage('')
    try {
      await request(`/api/admin/rooms/${encodeURIComponent(room.code)}/end`, 'POST')
      setMessage(`Room ${room.code} ended`)
      await refresh('rooms')
    } catch (error) { setError(error instanceof Error ? error.message : 'Couldn’t end the room. Please try again later') }
    finally { setBusy(null) }
  }

  const signOut = async () => { await logout(); location.href = '/' }

  return <>
    <Head><title>Dashboard · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className={`site-nav ${styles.nav}`}><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a>{user && <span className="who"><a href="/">Home</a><a href="/account" title={user.username}>{user.username}</a><button type="button" className="nav-button" onClick={signOut}>Sign out</button></span>}</header>
    <main className={styles.main}>
      <div className={styles.heading}><div><h1>Dashboard</h1><p>Manage accounts and rooms.</p></div>{user && <button type="button" className="secondary" onClick={() => void refresh()} disabled={loading || !!busy}>Refresh</button>}</div>
      {!user ? <p role="status">Checking admin access…</p> : <>
        <div className={styles.tabs} role="tablist" aria-label="Manage">
          <button type="button" id="users-tab" role="tab" aria-selected={tab === 'users'} aria-controls="users-panel" onClick={() => setTab('users')} disabled={!!busy}>Users</button>
          <button type="button" id="rooms-tab" role="tab" aria-selected={tab === 'rooms'} aria-controls="rooms-panel" onClick={() => setTab('rooms')} disabled={!!busy}>Rooms</button>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {message && <p className={styles.notice} role="status">{message}</p>}
        {loading && <p className={styles.notice} role="status">Updating…</p>}
        {tab === 'users' ? <section id="users-panel" role="tabpanel" aria-labelledby="users-tab" aria-busy={loading}>
          <div className={styles.tableWrap}><table className={styles.table}><caption className={styles.caption}>User accounts</caption><thead><tr><th scope="col">Username</th><th scope="col">Role</th><th scope="col">Registered</th><th scope="col">Last sign-in</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead><tbody>
            {users.map(account => <tr key={account.username}><th scope="row">{account.username}</th><td>{account.role === 'admin' ? 'Admin' : 'User'}</td><td>{dateText(account.createdAt)}</td><td>{dateText(account.lastLoginAt)}</td><td>{account.disabledAt ? 'Disabled' : 'Active'}</td><td><div className={styles.actions}><button type="button" className="secondary" disabled={!!busy} aria-label={`${account.disabledAt ? 'Enable' : 'Disable'} ${account.username}`} onClick={() => void accountAction(account, account.disabledAt ? 'enable' : 'disable')}>{account.disabledAt ? 'Enable' : 'Disable'}</button><button type="button" className="secondary" disabled={!!busy} aria-label={`Reset password ${account.username}`} onClick={() => void accountAction(account, 'reset-password')}>Reset password</button></div></td></tr>)}
            {!users.length && !loading && <tr><td colSpan={6}>No users yet</td></tr>}
          </tbody></table></div>
        </section> : <section id="rooms-panel" role="tabpanel" aria-labelledby="rooms-tab" aria-busy={loading}>
          <div className={styles.tableWrap}><table className={styles.table}><caption className={styles.caption}>Room status</caption><thead><tr><th scope="col">Room code</th><th scope="col">Host</th><th scope="col">Status</th><th scope="col">Created</th><th scope="col">Camera</th><th scope="col">Viewers</th><th scope="col">Actions</th></tr></thead><tbody>
            {rooms.map(room => <tr key={room.code}><th scope="row">{room.code}</th><td>{room.ownerName}</td><td>{room.status}</td><td>{dateText(room.createdAt)}</td><td>{room.phoneOnline ? 'Online' : 'Offline'}</td><td>{room.viewersOnline} online / {room.viewerCount} total</td><td><button type="button" className="secondary" disabled={!!busy} aria-label={`End room ${room.code}`} onClick={() => void endRoom(room)}>End room</button></td></tr>)}
            {!rooms.length && !loading && <tr><td colSpan={7}>No rooms right now</td></tr>}
          </tbody></table></div>
        </section>}
      </>}
    </main>
    {temporary && <div className={styles.scrim} onClick={event => { if (event.target === event.currentTarget) setTemporary(null) }}><section className={`glass thick ${styles.passwordSheet}`} role="dialog" aria-modal="true" aria-labelledby="temporary-title">
      <h2 id="temporary-title">Temporary password for {temporary.username}</h2>
      <p>Tell the user in person or by private message. It can’t be shown again after closing</p>
      <p className={styles.password} aria-label="Temporary password">{temporary.temporaryPassword}</p>
      <p className={styles.expires}>Valid until {dateText(temporary.expiresAt)}. It works for one sign-in only; the user must then set a new password.</p>
      <button ref={closeButton} type="button" className="primary" onClick={() => setTemporary(null)}>Close</button>
    </section></div>}
  </>
}
