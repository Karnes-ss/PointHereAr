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
    if (!/^[A-Za-z0-9]{4,20}$/.test(name)) return setError('用户名要 4–20 位字母或数字')
    if (password.length < 8) return setError('密码至少 8 位')
    if (password !== confirm) return setError('两次输入的密码不一样')
    if (!agreed) return setError('请先阅读并同意《用户协议》和《隐私政策》')
    setBusy(true); setError('')
    const result = await register(name, password)
    if (result.user) return location.replace(next)
    setBusy(false)
    setError(result.error || '没能注册，请稍后再试')
  }

  return <AuthLayout title="注册">
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>注册</h1>
      <label className="field" htmlFor="username">用户名
        <input id="username" className="input" autoComplete="username" placeholder="4–20 位字母或数字" value={username} onChange={event => setUsername(event.target.value)} autoFocus />
      </label>
      <label className="field" htmlFor="password">密码
        <span className="input-wrap">
          <input id="password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="至少 8 位" value={password} onChange={event => setPassword(event.target.value)} />
          <button type="button" className="reveal" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? '隐藏密码' : '显示密码'}>{showPassword ? <EyeOff size={20} strokeWidth={1.75} /> : <Eye size={20} strokeWidth={1.75} />}</button>
        </span>
      </label>
      <label className="field" htmlFor="confirm">确认密码
        <input id="confirm" className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} />
      </label>
      <Agreement checked={agreed} onChange={setAgreed} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary block" disabled={busy}>{busy ? '正在注册…' : '注册'}</button>
      <p className="auth-links"><span>已有账号？<a href={`/login${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`}>返回登录</a></span></p>
    </form>
  </AuthLayout>
}
