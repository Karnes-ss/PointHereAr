import {useEffect, useId, useState, type FormEvent} from 'react'

export function RoomCodeForm({label, invitedRoom}: {label: string, invitedRoom?: string}) {
  const id = useId()
  const [code, setCode] = useState('')
  const [choice, setChoice] = useState<string | null>(null)
  const [cameraAvailable, setCameraAvailable] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const enter = (role: 'phone' | 'expert', room: string) => { location.href = `/${role}.html?room=${room}` }
  async function join(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    await checkRoom(code)
  }
  useEffect(() => {
    if (invitedRoom !== undefined) {
      setCode(invitedRoom)
      void checkRoom(invitedRoom)
    }
  }, [invitedRoom])
  async function checkRoom(raw: string) {
    setError(''); setBusy(true)
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(raw)}/lookup`, {cache: 'no-store'})
      const result = await response.json()
      if (!response.ok) { setError(result.error || 'Couldn’t check the room. Please try again'); return }
      if (!/^[A-Z2-9]{6}$/.test(result.room) || !['taken', 'open'].includes(result.camera)) throw new Error('Invalid room lookup')
      setCameraAvailable(result.camera === 'open')
      setChoice(result.room)
    } catch {
      setError('Couldn’t check the room. Please try again')
    } finally { setBusy(false) }
  }
  return <div className="room-code-form">
    {choice ? <div className="room-code-choice">
      <h2>{cameraAvailable ? `Room ${choice} is waiting for a camera` : `Room ${choice} already has a camera`}</h2>
      <p>{cameraAvailable ? 'Are you the one sharing what you see? Use a phone to share your camera, or choose “Just watch”.' : 'Someone is already sharing. Join to watch and annotate; your camera stays off.'}</p>
      <div className="room-code-actions">{cameraAvailable && <button type="button" className="primary" onClick={() => enter('phone', choice)}>Share my camera</button>}<button type="button" className="secondary" onClick={() => enter('expert', choice)}>Just watch</button></div>
      <button type="button" className="room-code-change" onClick={() => setChoice(null)}>Use a different code</button>
    </div> : <form onSubmit={join}>
      <label htmlFor={id}>{label}</label>
      <div className="room-code-line"><input id={id} className="input" aria-label="Room code" maxLength={6} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="Room code" value={code} disabled={busy} onChange={event => setCode(event.target.value.replace(/\s/g, '').toUpperCase())} onPaste={event => { event.preventDefault(); setCode(event.clipboardData.getData('text').replace(/\s/g, '').toUpperCase().slice(0, 6)) }} /><button type="submit" className="secondary" disabled={busy}>Join</button></div>
      {error && <p className="room-code-error" role="alert">{error}</p>}
    </form>}
  </div>
}
