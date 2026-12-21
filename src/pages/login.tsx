import {useEffect, useState, type FormEvent} from 'react'
import {useRouter} from 'next/router'
import {Eye, EyeOff} from 'lucide-react'
import {Agreement, AuthLayout} from '@/components/auth-layout'
import {currentUser, login, safeNext, passwordUrl} from '@/lib/session'

export default function LoginPage() {
  const router = useRouter()
  const next = safeNext(router.query.next)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [joining, setJoining] = useState(false)
  const [roomCode, setRoomCode] = useState('')
  const [roomError, setRoomError] = useState('')
  const [joinRole, setJoinRole] = useState('')

  useEffect(() => {
    if (!router.isReady) return
    currentUser().then(user => { if (user) location.replace(user.mustChangePassword ? passwordUrl(next) : next) })
  }, [router.isReady, next])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!username.trim() || !password) return setError('Enter your username and password')
    if (!agreed) return setError('Please read and accept the Terms of Service and Privacy Policy')
    setBusy(true); setError('')
    const result = await login(username.trim(), password)
    if (result.user) return location.replace(result.mustChangePassword ? passwordUrl(next) : next)
    setBusy(false)
    setError(result.error || 'Couldn’t sign in. Please try again later')
  }

  function joinRoom(event: FormEvent) {
    event.preventDefault()
    const code = roomCode.trim().toUpperCase()
    if (!/^[A-Z2-9]{6}$/.test(code)) return setRoomError('A room code is 6 letters or digits. Please check it')
    if (!joinRole) return setRoomError('Choose whether to share your camera or view & annotate')
    location.href = `/${joinRole}.html?room=${code}`
  }

  return <AuthLayout title="Sign in">
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>Sign in</h1>
      <label className="field" htmlFor="username">Username
        <input id="username" className="input" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} autoFocus />
      </label>
      <label className="field" htmlFor="password">Password
        <span className="input-wrap">
          <input id="password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
          <button type="button" className="reveal" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={20} strokeWidth={1.75} /> : <Eye size={20} strokeWidth={1.75} />}</button>
        </span>
      </label>
      <Agreement checked={agreed} onChange={setAgreed} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <p className="auth-links"><a href={`/register${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`}>Create account</a></p>
    </form>
    <div className="or">or</div>
    {joining
      ? <form className="join-form" onSubmit={joinRoom} noValidate>
        <div className="button-line"><label><input type="radio" name="join-role" checked={joinRole === 'phone'} onChange={() => setJoinRole('phone')} />Share my camera</label><label><input type="radio" name="join-role" checked={joinRole === 'expert'} onChange={() => setJoinRole('expert')} />View & annotate</label></div>
        <div className="join-line"><input id="join-code" className="input" maxLength={6} placeholder="6-character room code" aria-label="Room code" autoComplete="off" value={roomCode} onChange={event => { setRoomCode(event.target.value); setRoomError('') }} autoFocus /><button type="submit" className="secondary">Join room</button></div>
        <p className={roomError ? 'form-error' : 'form-hint'} role={roomError ? 'alert' : undefined}>{roomError || 'Invited? No account needed. Choose your role and enter the room code.'}</p>
      </form>
      : <button type="button" className="secondary block" onClick={() => setJoining(true)}>Join with a room code</button>}
  </AuthLayout>
}
