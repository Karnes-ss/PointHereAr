import {useEffect, useState, type FormEvent} from 'react'
import {useRouter} from 'next/router'
import {Eye, EyeOff} from 'lucide-react'
import {Agreement, AuthLayout} from '@/components/auth-layout'
import {currentUser, register, safeNext, passwordUrl} from '@/lib/session'

export default function RegisterPage() {
  const router = useRouter()
  const next = safeNext(router.query.next)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!router.isReady) return
    currentUser().then(user => { if (user) location.replace(user.mustChangePassword ? passwordUrl(next) : next) })
  }, [router.isReady, next])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const name = username.trim()
    if (!/^[A-Za-z0-9]{4,20}$/.test(name)) return setError('Username must be 4–20 letters or digits')
    if (password.length < 8) return setError('Password must be at least 8 characters')
    if (password !== confirm) return setError('The two passwords don’t match')
    if (!agreed) return setError('Please read and accept the Terms of Service and Privacy Policy')
    setBusy(true); setError('')
    const result = await register(name, password)
    if (result.user) return location.replace(next)
    setBusy(false)
    setError(result.error || 'Couldn’t create the account. Please try again later')
  }

  return <AuthLayout title="Create account">
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>Create account</h1>
      <label className="field" htmlFor="username">Username
        <input id="username" className="input" autoComplete="username" placeholder="4–20 letters or digits" value={username} onChange={event => setUsername(event.target.value)} autoFocus />
      </label>
      <label className="field" htmlFor="password">Password
        <span className="input-wrap">
          <input id="password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={event => setPassword(event.target.value)} />
          <button type="button" className="reveal" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={20} strokeWidth={1.75} /> : <Eye size={20} strokeWidth={1.75} />}</button>
        </span>
      </label>
      <label className="field" htmlFor="confirm">Confirm password
        <input id="confirm" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} />
      </label>
      <Agreement checked={agreed} onChange={setAgreed} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary block" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
      <p className="auth-links"><span>Already have an account?<a href={`/login${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`}>Sign in</a></span></p>
    </form>
  </AuthLayout>
}
