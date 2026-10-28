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
  const [joinRole, setJoinRole] = useState('phone')

  useEffect(() => {
    if (!router.isReady) return
    currentUser().then(user => { if (user) location.replace(user.mustChangePassword ? passwordUrl(next) : next) })
  }, [router.isReady, next])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!username.trim() || !password) return setError('请填写用户名和密码')
    if (!agreed) return setError('请先阅读并同意《用户协议》和《隐私政策》')
    setBusy(true); setError('')
    const result = await login(username.trim(), password)
    if (result.user) return location.replace(result.mustChangePassword ? passwordUrl(next) : next)
    setBusy(false)
    setError(result.error || '没能登录，请稍后再试')
  }

  function joinRoom(event: FormEvent) {
    event.preventDefault()
    const code = roomCode.trim().toUpperCase()
    if (!/^[A-Z2-9]{6}$/.test(code)) return setRoomError('房间码是 6 位字母或数字，请检查一下')
    location.href = `/${joinRole}.html?room=${code}`
  }

  return <AuthLayout title="登录">
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>登录</h1>
      <label className="field" htmlFor="username">用户名
        <input id="username" className="input" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} autoFocus />
      </label>
      <label className="field" htmlFor="password">密码
        <span className="input-wrap">
          <input id="password" className="input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
          <button type="button" className="reveal" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? '隐藏密码' : '显示密码'}>{showPassword ? <EyeOff size={20} strokeWidth={1.75} /> : <Eye size={20} strokeWidth={1.75} />}</button>
        </span>
      </label>
      <Agreement checked={agreed} onChange={setAgreed} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary block" disabled={busy}>{busy ? '正在登录…' : '登录'}</button>
      <p className="auth-links"><a href={`/register${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`}>注册账号</a></p>
    </form>
    <div className="or">或</div>
    {joining
      ? <form className="join-form" onSubmit={joinRoom} noValidate>
        <div className="button-line"><label><input type="radio" name="join-role" checked={joinRole === 'phone'} onChange={() => setJoinRole('phone')} />我来拍现场</label><label><input type="radio" name="join-role" checked={joinRole === 'expert'} onChange={() => setJoinRole('expert')} />我来看画面</label></div>
        <div className="join-line"><input id="join-code" className="input" maxLength={6} placeholder="输入 6 位房间码" aria-label="房间码" autoComplete="off" value={roomCode} onChange={event => { setRoomCode(event.target.value); setRoomError('') }} autoFocus /><button type="submit" className="secondary">加入房间</button></div>
        <p className={roomError ? 'form-error' : 'form-hint'} role={roomError ? 'alert' : undefined}>{roomError || '受邀加入不用登录，选择你要做的事，再输入房间码。'}</p>
      </form>
      : <button type="button" className="secondary block" onClick={() => setJoining(true)}>用房间码加入</button>}
  </AuthLayout>
}
