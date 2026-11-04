import {useEffect, useState, type FormEvent} from 'react'
import {AuthLayout} from '@/components/auth-layout'
import {changePassword, currentUser, deleteAccount, loginUrl, passwordUrl, type User} from '@/lib/session'
import styles from './account.module.css'

export default function AccountPage() {
  const [user, setUser] = useState<User | null>(null)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [deletePassword, setDeletePassword] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)
  const [busy, setBusy] = useState<'' | 'password' | 'delete'>('')
  const [passwordError, setPasswordError] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    currentUser().then(account => {
      if (!active) return
      if (!account) return location.replace(loginUrl('/account'))
      if (account.mustChangePassword) return location.replace(passwordUrl('/account'))
      setUser(account)
    })
    return () => { active = false }
  }, [])

  async function updatePassword(event: FormEvent) {
    event.preventDefault()
    if (!user || busy) return
    setMessage(''); setPasswordError('')
    if (!currentPassword) return setPasswordError('请填写当前密码')
    if (newPassword.length < 8) return setPasswordError('密码至少 8 位')
    if (newPassword.length > 128) return setPasswordError('密码最多 128 位')
    if (newPassword !== confirmPassword) return setPasswordError('两次输入的密码不一样')
    setBusy('password')
    const result = await changePassword(currentPassword, newPassword)
    setBusy('')
    if (!result.user) return setPasswordError(result.error || '没能修改密码，请稍后再试')
    setCurrentPassword(''); setNewPassword(''); setConfirmPassword(''); setDeletePassword('')
    setMessage('密码已修改，其他设备已退出登录')
  }

  async function removeAccount(event: FormEvent) {
    event.preventDefault()
    if (!user || busy) return
    setDeleteError('')
    if (!deletePassword) return setDeleteError('请再次输入密码')
    if (!acknowledged) return setDeleteError('请先确认知道注销后无法恢复')
    setBusy('delete')
    const result = await deleteAccount(deletePassword)
    if (result.ok) return location.replace('/')
    setBusy('')
    setDeleteError(result.error || '没能注销账号，请稍后再试')
  }

  const disabled = !user || !!busy
  return <AuthLayout title="账号">
    <div><h1>账号</h1><p className="form-hint">用户名：<strong>{user?.username || '正在读取…'}</strong></p></div>
    <form className={`auth-form ${styles.section}`} onSubmit={updatePassword} noValidate aria-labelledby="change-password-title">
      <h2 id="change-password-title">修改密码</h2>
      <label className="field" htmlFor="current-password">当前密码
        <input id="current-password" className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} disabled={disabled} />
      </label>
      <label className="field" htmlFor="new-password">新密码
        <input id="new-password" className="input" type="password" autoComplete="new-password" placeholder="8–128 位" value={newPassword} onChange={event => setNewPassword(event.target.value)} disabled={disabled} />
      </label>
      <label className="field" htmlFor="confirm-password">确认新密码
        <input id="confirm-password" className="input" type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} disabled={disabled} />
      </label>
      {passwordError && <p className="form-error" role="alert">{passwordError}</p>}
      {message && <p className={styles.message} role="status">{message}</p>}
      <button className="primary block" type="submit" disabled={disabled}>{busy === 'password' ? '正在修改…' : '修改密码'}</button>
    </form>
    <section className={styles.section} aria-labelledby="delete-account-title">
      <h2 id="delete-account-title">注销账号</h2>
      {user?.role === 'admin' ? <p className="form-hint">管理员账号请联系其他管理员处理</p> : <form className="auth-form" onSubmit={removeAccount} noValidate>
        <p className="form-hint">注销后，账号和登录记录会被删除，你创建的房间会结束。此操作无法恢复。</p>
        <label className="field" htmlFor="delete-password">再次输入密码
          <input id="delete-password" className="input" type="password" autoComplete="current-password" value={deletePassword} onChange={event => setDeletePassword(event.target.value)} disabled={disabled} />
        </label>
        <label className="agree"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} disabled={disabled} /><span className="check" aria-hidden="true" /><span>我知道注销后无法恢复</span></label>
        {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
        <button className="end block" type="submit" disabled={disabled || !acknowledged || !deletePassword}>{busy === 'delete' ? '正在注销…' : '注销账号'}</button>
      </form>}
    </section>
    <p className="auth-links"><a href="/">返回首页</a></p>
  </AuthLayout>
}
