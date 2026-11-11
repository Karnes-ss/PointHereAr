import {useEffect, useState, type FormEvent} from 'react'
import {useRouter} from 'next/router'
import {Eye, EyeOff} from 'lucide-react'
import {AuthLayout} from '@/components/auth-layout'
import {currentUser, loginUrl, safeNext, setPassword} from '@/lib/session'

export default function SetPasswordPage() {
  const router = useRouter()
  const requested = safeNext(router.query.next)
  const next = /^\/set-password(?:[/?#]|$)/.test(requested) ? '/' : requested
  const [ready, setReady] = useState(false)
  const [password, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!router.isReady) return
    let active = true
    currentUser().then(user => {
      if (!active) return
      if (!user) return location.replace(loginUrl(next))
      if (!user.mustChangePassword) return location.replace(next)
      setReady(true)
    })
    return () => { active = false }
  }, [router.isReady, next])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready || busy) return
    if (password.length < 8) return setError('Password must be at least 8 characters')
    if (password.length > 128) return setError('Password can be at most 128 characters')
    if (password !== confirm) return setError('The two passwords don’t match')
    setBusy(true); setError('')
    const result = await setPassword(password)
    if (result.user && !result.mustChangePassword) return location.replace(next)
    setBusy(false)
    setError(result.error || 'Couldn’t set the new password. Please try again later')
  }

  return <AuthLayout title="Set a new password">
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>Set a new password</h1>
      <p className="form-hint">Choose your own password and use it to sign in from now on.</p>
      <label className="field" htmlFor="new-password">New password
        <span className="input-wrap">
          <input id="new-password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={event => setNewPassword(event.target.value)} disabled={!ready || busy} autoFocus />
          <button type="button" className="reveal" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={20} strokeWidth={1.75} /> : <Eye size={20} strokeWidth={1.75} />}</button>
        </span>
      </label>
      <label className="field" htmlFor="confirm-password">Confirm new password
        <input id="confirm-password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} disabled={!ready || busy} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary block" disabled={!ready || busy}>{busy ? 'Saving…' : 'Set a new password'}</button>
    </form>
  </AuthLayout>
}
