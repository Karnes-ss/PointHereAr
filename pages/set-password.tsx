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
    if (password.length < 8) return setError('密码至少 8 位')
    if (password.length > 128) return setError('密码最多 128 位')
    if (password !== confirm) return setError('两次输入的密码不一样')
    setBusy(true); setError('')
    const result = await setPassword(password)
    if (result.user && !result.mustChangePassword) return location.replace(next)
    setBusy(false)
    setError(result.error || '没能设置新密码，请稍后再试')
  }

  return <AuthLayout title="设置新密码">
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>设置新密码</h1>
      <p className="form-hint">请设置自己的密码，之后用新密码登录。</p>
      <label className="field" htmlFor="new-password">新密码
        <span className="input-wrap">
          <input id="new-password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="至少 8 位" value={password} onChange={event => setNewPassword(event.target.value)} disabled={!ready || busy} autoFocus />
          <button type="button" className="reveal" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? '隐藏密码' : '显示密码'}>{showPassword ? <EyeOff size={20} strokeWidth={1.75} /> : <Eye size={20} strokeWidth={1.75} />}</button>
        </span>
      </label>
      <label className="field" htmlFor="confirm-password">确认新密码
        <input id="confirm-password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} disabled={!ready || busy} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary block" disabled={!ready || busy}>{busy ? '正在设置…' : '设置新密码'}</button>
    </form>
  </AuthLayout>
}
