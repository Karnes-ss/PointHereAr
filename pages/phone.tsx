import {useEffect, useState, type FormEvent} from 'react'
import {currentUser, passwordUrl} from '@/lib/session'
import Head from 'next/head'

export default function PhonePage() {
  const [needsLogin, setNeedsLogin] = useState(false)
  const [roomCode, setRoomCode] = useState('')
  const [roomError, setRoomError] = useState('')
  function joinRoom(event: FormEvent) {
    event.preventDefault()
    const code = roomCode.trim().toUpperCase()
    if (!/^[A-Z2-9]{6}$/.test(code)) return setRoomError('A room code is 6 letters or digits. Please check it')
    location.href = `/phone.html?room=${code}`
  }
  useEffect(() => {
    let active = true
    document.body.classList.add('phone-page')
    const launch = () => { if (active) void import('../src/phone.js') }
    currentUser().then(user => {
      if (!active) return
      if (user?.mustChangePassword) return location.replace(passwordUrl(location.pathname + location.search))
      if (user || new URLSearchParams(location.search).has('room')) launch()
      else setNeedsLogin(true)
    })
    return () => { active = false; document.body.classList.remove('phone-page') }
  }, [])

  return <>
    <div id="connection-notice" className="connection-notice glass thick hidden" role="status" aria-live="polite" />
    <Head><title>Camera · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" /></Head>
    <canvas id="camera" />
    {needsLogin && <div className="startup"><h1>Sign in to create a room</h1><a className="primary" href="/login?next=/phone.html">Sign in</a><form onSubmit={joinRoom}><label htmlFor="phone-join-code">I have a room code</label><div className="join-line"><input id="phone-join-code" className="input" aria-label="Room code" maxLength={6} value={roomCode} onChange={event => setRoomCode(event.target.value)} placeholder="6-character room code" /><button className="secondary" type="submit">Join room</button></div>{roomError && <p role="alert">{roomError}</p>}</form></div>}
    <div className={`phone-shell${needsLogin ? ' hidden' : ''}`}>
      <header className="topbar"><div className="strip glass"><span className="eyebrow">PointHereAr <span id="mode-badge" /></span><strong id="phone-mode-label">Live camera</strong></div><span className="strip glass"><span id="tracking-pill" className="pill">Camera off</span></span></header>
      <details id="phone-viewers" className="member-panel glass"><summary id="phone-viewer-count">0 watching</summary><div id="phone-viewer-list" /><label className="ask-each"><input id="ask-each" type="checkbox" />Ask before new viewers join</label></details>
      <div id="camera-off" className="camera-off hidden" aria-live="polite"><div className="camera-off-box"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 2l20 20" /><path d="M7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16" /><path d="M9.5 4h5L17 7h3a2 2 0 0 1 2 2v7.5" /><path d="M14.12 15.12a3 3 0 1 1-4.24-4.24" /></svg><span>Camera off</span></div><p>They see nothing until you allow it</p></div>
      <div id="startup" className="startup"><h1>Share your camera</h1><p>Point your camera at what you need help with. They can see it, talk with you and annotate it.</p><button id="start-ar" className="primary" disabled>Preparing camera…</button><button id="start-sim" className="secondary hidden">Desktop simulation</button><small id="secure-warning" /></div>
      <div className="phone-bottom glass thick">
        <div id="join-toast" className="join-toast hidden" role="status" aria-live="polite" />
        <div className="room-line"><span>Room code<strong id="room-code">Creating</strong></span><button id="copy-link" className="text-button" disabled>Copy invite link</button></div>
        <div id="join-request" className="join-request hidden"><span id="join-request-text">Someone wants to see your camera. Allow?</span><ul className="perms" aria-label="Once allowed, they can"><li>See your live camera view</li><li>Talk with you</li><li>Point things out with arrows and lines</li></ul><p id="join-request-later" className="join-later">After this, others with your link join without asking. You can change this in the viewer list.</p><div className="button-line"><button id="approve-join" className="primary">Allow & open camera</button><button id="reject-join" className="secondary">Decline</button></div></div>
        <div id="phone-status">Creating room…</div><div id="phone-lock-status" className="hidden" role="status" /><div id="audio-status" className="audio-status">Microphone off</div>
        <div className="button-line"><button id="retry-media-phone" className="secondary hidden">Reconnect</button><button id="retry-mic-phone" className="secondary hidden">Turn on microphone</button><button id="mute-phone" className="secondary" disabled>Mute</button><button id="clear-phone" className="secondary" disabled>Clear all</button><button id="end-phone" className="end" disabled>End</button></div>
      </div>
      <audio id="remote-audio" autoPlay playsInline />
      <div id="freeze-banner" className="freeze-banner glass hidden">They’re annotating. Hold your phone still</div>
    </div>
  </>
}
