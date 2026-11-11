import {useEffect, useState} from 'react'
import Head from 'next/head'
import {currentUser, loginUrl, passwordUrl, logout, type User} from '@/lib/session'

export default function ExpertPage() {
  const [user, setUser] = useState<User | null>(null)

  // Initiators sign in; invited viewers can join as guests.
  useEffect(() => {
    let active = true
    document.body.classList.add('expert-page', 'checking')
    currentUser().then(found => {
      if (!active) return
      if (found?.mustChangePassword) return location.replace(passwordUrl(location.pathname + location.search))
      const params = new URLSearchParams(location.search)
      if (!found && (params.get('create') === '1' || !params.get('room'))) return location.replace(loginUrl(location.pathname + location.search))
      setUser(found)
      document.body.classList.remove('checking')
      void import('../src/expert.js')
    })
    return () => {
      active = false
      document.body.classList.remove('expert-page', 'checking')
      delete document.body.dataset.stage
    }
  }, [])

  const signOut = async () => { await logout(); location.href = '/' }

  return <>
    <div id="connection-notice" className="connection-notice glass thick hidden" role="status" aria-live="polite" />
    <Head><title>View & mark · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a><span className="who"><span>{user?.username || 'Joining as a guest'}</span>{user && <button type="button" className="nav-button" onClick={signOut}>Sign out</button>}</span></header>
    <main className="lobby">
      <section className="inv">
        <div className="inv-head"><h1 id="lobby-title">View & mark</h1><span id="peer-status" className="pill">No room yet</span></div>
        <p id="lobby-sub" className="sub">Create a room, then send the QR code or link. They open the camera on their phone, and you mark spots on their view.</p>
        <div id="invite-info" className="invite-info hidden">
          <div className="qr"><div id="invite-qr" className="qr-box" role="img" aria-label="QR code for the camera invite link" /><span>Scan with a phone camera</span></div>
          <div>
            <div className="lbl">Room code</div>
            <strong id="invite-code" className="code" />
            <div className="lbl">Camera invite link</div>
            <div className="linkrow"><span id="invite-link" className="link-box">Creating link…</span><button id="copy-phone-link" className="primary">Copy link</button></div>
            <span className="invite-hint">They open the link on their phone, check the room code matches, then tap “Allow sharing”</span>
            <button id="invite-more-lobby" className="secondary hidden">Invite others to watch</button>
          </div>
          <ol id="invite-steps" className="steps" data-step="2"><li>Room created</li><li>They open the link</li><li>Full screen once allowed</li></ol>
          <p className="fine">You see nothing from their camera until they tap “Allow sharing”.<span id="invite-expiry">The invite is valid for 15 minutes.</span></p>
        </div>
        <button id="create-room" className="primary create-room" disabled>Create room</button>
        <details className="join-existing"><summary>Have a room code?</summary><div className="join-line"><input id="room-input" aria-label="Room code" maxLength={6} placeholder="6-character room code" autoComplete="off" /><button id="join-btn" className="secondary" disabled>Join room</button></div></details>
        <div id="my-rooms" className="my-rooms hidden"><div className="lbl">My rooms</div><ul id="my-rooms-list" /></div>
      </section>
    </main>
    <div className="status-bar thick" role="status" aria-live="polite">
      <p id="expert-status">Create a room or enter a room code</p><button id="retry-media-expert" className="secondary hidden">Reconnect</button>
      <div className="audio-line"><button id="enable-mic-expert" className="secondary" disabled>Turn on voice</button><button id="mute-expert" className="secondary" disabled>Mute</button><span id="audio-status" className="audio-status">Click “Turn on voice” to allow the microphone</span></div>
    </div>
    <p className="lobby-note">Arrows remember their spot from nearby detail. On blank walls or plain desks they may drift, so ask them to include more of the surroundings.</p>
    <section className="viewer" aria-label="Their camera view">
      <canvas id="ambient" className="ambient" aria-hidden="true" />
      <div id="image-stage" className="image-stage"><video id="live-video" className="hidden" autoPlay playsInline muted /><img id="relay-frame" alt="Live view" className="hidden" /><div id="freeze-stage" className="freeze-stage hidden"><img id="freeze-image" alt="Paused view" /><canvas id="annotation-overlay" aria-label="Place arrows or draw on the paused view" /><div id="freeze-sync" className="freeze-sync glass thick hidden">Getting a sharp frame. Tap now and the mark is placed when it arrives</div></div><div id="empty-state" className="empty-state">Waiting for their camera</div></div>
      <div className="hud hud-top"><span className="strip glass"><i className="dot good" /><span id="video-status">No video yet</span></span><span className="hud-right"><span id="session-code" className="strip glass" /><button id="reset-zoom" className="glass glass-btn hidden" disabled>Reset</button><button id="fullscreen-btn" className="glass glass-btn">Full screen</button><button id="leave-room" className="end">Leave</button><button id="end-room" className="end hidden">End room</button></span></div>
      <div className="viewer-members"><details id="expert-viewers" className="member-panel glass"><summary id="expert-viewer-count">0 watching</summary><div id="expert-viewer-list" /></details><span id="annotation-owner" className="strip glass hidden" role="status" /><button id="invite-more-session" className="glass glass-btn hidden">Invite others to watch</button></div>
      <div className="hud hud-bottom"><div className="dock glass"><button id="freeze-btn" className="primary" disabled>Pause</button><span className="sep" aria-hidden="true" /><button id="arrow-tool" className="tool-button selected" aria-pressed="true">Arrow</button><button id="draw-tool" className="tool-button" aria-pressed="false">Pen</button><button id="undo-expert" className="secondary" disabled>Undo</button><button id="live-btn" className="secondary" disabled>Back to live</button><span className="sep" aria-hidden="true" /><button id="clear-expert" className="secondary" disabled>Clear all</button></div></div>
    </section>
    <audio id="remote-audio" autoPlay playsInline />
  </>
}
