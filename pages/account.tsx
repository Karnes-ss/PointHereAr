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
    if (!currentPassword) return setPasswordError('Enter your current password')
    if (newPassword.length < 8) return setPasswordError('Password must be at least 8 characters')
    if (newPassword.length > 128) return setPasswordError('Password can be at most 128 characters')
    if (newPassword !== confirmPassword) return setPasswordError('The two passwords don’t match')
    setBusy('password')
    const result = await changePassword(currentPassword, newPassword)
    setBusy('')
    if (!result.user) return setPasswordError(result.error || 'Couldn’t change the password. Please try again later')
    setCurrentPassword(''); setNewPassword(''); setConfirmPassword(''); setDeletePassword('')
    setMessage('Password changed. Other devices have been signed out')
  }

  async function removeAccount(event: FormEvent) {
    event.preventDefault()
    if (!user || busy) return
    setDeleteError('')
    if (!deletePassword) return setDeleteError('Enter your password again')
    if (!acknowledged) return setDeleteError('Please confirm you understand this can’t be undone')
    setBusy('delete')
    const result = await deleteAccount(deletePassword)
    if (result.ok) return location.replace('/')
    setBusy('')
    setDeleteError(result.error || 'Couldn’t delete the account. Please try again later')
  }

  const disabled = !user || !!busy
  return <AuthLayout title="Account">
    <div><h1>Account</h1><p className="form-hint">Username: <strong>{user?.username || 'Loading…'}</strong></p></div>
    <form className={`auth-form ${styles.section}`} onSubmit={updatePassword} noValidate aria-labelledby="change-password-title">
      <h2 id="change-password-title">Change password</h2>
      <label className="field" htmlFor="current-password">Current password
        <input id="current-password" className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} disabled={disabled} />
      </label>
      <label className="field" htmlFor="new-password">New password
        <input id="new-password" className="input" type="password" autoComplete="new-password" placeholder="8–128 characters" value={newPassword} onChange={event => setNewPassword(event.target.value)} disabled={disabled} />
      </label>
      <label className="field" htmlFor="confirm-password">Confirm new password
        <input id="confirm-password" className="input" type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} disabled={disabled} />
      </label>
      {passwordError && <p className="form-error" role="alert">{passwordError}</p>}
      {message && <p className={styles.message} role="status">{message}</p>}
      <button className="primary block" type="submit" disabled={disabled}>{busy === 'password' ? 'Changing…' : 'Change password'}</button>
    </form>
    <section className={styles.section} aria-labelledby="delete-account-title">
      <h2 id="delete-account-title">Delete account</h2>
      {user?.role === 'admin' ? <p className="form-hint">Admin accounts must be removed by another admin</p> : <form className="auth-form" onSubmit={removeAccount} noValidate>
        <p className="form-hint">Deleting removes your account and sign-ins, and ends the rooms you created. This can’t be undone.</p>
        <label className="field" htmlFor="delete-password">Password
          <input id="delete-password" className="input" type="password" autoComplete="current-password" value={deletePassword} onChange={event => setDeletePassword(event.target.value)} disabled={disabled} />
        </label>
        <label className="agree"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} disabled={disabled} /><span className="check" aria-hidden="true" /><span>I understand this can’t be undone</span></label>
        {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
        <button className="end block" type="submit" disabled={disabled || !acknowledged || !deletePassword}>{busy === 'delete' ? 'Deleting…' : 'Delete account'}</button>
      </form>}
    </section>
    <p className="auth-links"><a href="/">Back to home</a>{user?.role === 'admin' && <> · <a href="/admin">Dashboard</a></>}</p>
  </AuthLayout>
}
