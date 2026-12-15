import {useEffect, useState} from 'react'
import Head from 'next/head'
import {currentUser, loginUrl, passwordUrl, logout, type User} from '@/lib/session'

export default function ExpertPage() {
  const [user, setUser] = useState<User | null>(null)

  // Only the host needs an account.
  useEffect(() => {
    let active = true
    document.body.classList.add('expert-page', 'checking')
    currentUser().then(found => {
      if (!active) return
      if (found?.mustChangePassword) return location.replace(passwordUrl(location.pathname + location.search))
      const params = new URLSearchParams(location.search)
      if (!found && (params.get('create') === '1' || !params.get('room'))) return location.replace(loginUrl(location.pathname + location.search))
      setUser(found)
      if (!found) document.body.dataset.guest = '1'
      document.body.classList.remove('checking')
      void import('../src/expert.js')
    })
    return () => {
      active = false
      document.body.classList.remove('expert-page', 'checking')
      delete document.body.dataset.stage
      delete document.body.dataset.guest
      delete document.body.dataset.naming
    }
  }, [])

  const signOut = async () => { await logout(); location.href = '/' }

  return <>
    <div id="connection-notice" className="connection-notice glass thick hidden" role="status" aria-live="polite" />
    <Head><title>Remote view · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a><span className="who"><span>{user?.username || 'Joining as a guest'}</span>{user && <button type="button" className="nav-button" onClick={signOut}>Sign out</button>}</span></header>
    <main className="lobby">
      <section className="inv">
        <div className="inv-head"><h1 id="lobby-title">Remote view</h1><span id="peer-status" className="pill">No room yet</span></div>
        <p id="lobby-sub" className="sub">Create a room and send the QR code or link. Invitees choose whether to share their camera or watch.</p>
        <form id="guest-name-form" className="guest-name hidden"><label htmlFor="guest-name">Your name</label><div className="join-line"><input id="guest-name" maxLength={20} autoComplete="nickname" placeholder="e.g. Alex" /><button type="submit" className="primary">Join</button></div><small>Everyone in the room sees this name. Leave it blank to join as “Viewer”.</small></form>
        <div id="invite-info" className="invite-info hidden">
          <div className="qr"><div id="invite-qr" className="qr-box" role="img" aria-label="QR code for the room invite link" /><span>Scan to join the room</span></div>
          <div>
            <div className="lbl">Room code</div>
            <strong id="invite-code" className="code" />
            <div className="lbl">Room invite link</div>
            <div className="linkrow"><span id="invite-link" className="link-box">Creating link…</span><button id="copy-phone-link" className="primary">Copy link</button></div>
            <span className="invite-hint">They open the link and choose “Share my camera” or “Just watch”</span>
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
      <div className="audio-line"><button id="enable-mic-expert" className="secondary" disabled>Join audio</button><button id="mute-expert" className="secondary" disabled>Mute</button><span id="audio-status" className="audio-status">Click “Join audio” to talk with them</span></div>
    </div>
    <p className="lobby-note">Arrows anchor to nearby detail and may drift on blank walls or plain desks. Ask them to include more of the surroundings.</p>
    <section className="viewer" aria-label="Their camera view">
      <canvas id="ambient" className="ambient" aria-hidden="true" />
      <div id="image-stage" className="image-stage"><video id="live-video" className="hidden" autoPlay playsInline muted /><img id="relay-frame" alt="Live view" className="hidden" /><div id="freeze-stage" className="freeze-stage hidden"><img id="freeze-image" alt="Frozen image" /><canvas id="annotation-overlay" aria-label="Place arrows or draw on the frozen image" /><div id="freeze-sync" className="freeze-sync glass thick hidden">Loading a sharper image. You can tap now; the annotation is placed when it’s ready</div></div><div id="empty-state" className="empty-state">Waiting for their camera</div></div>
      <div className="hud hud-top"><span className="strip glass"><i className="dot good" /><span id="video-status">No video yet</span></span><span className="hud-right"><span id="session-code" className="strip glass" /><button id="reset-zoom" className="glass glass-btn hidden" disabled>Reset</button><button id="fullscreen-btn" className="glass glass-btn">Full screen</button><button id="leave-room" className="end">Leave</button><button id="end-room" className="end hidden">End room</button></span></div>
      <div className="viewer-members"><details id="expert-viewers" className="member-panel glass"><summary id="expert-viewer-count">0 watching</summary><div id="expert-viewer-list" /></details><span id="annotation-owner" className="strip glass hidden" role="status" /><button id="invite-more-session" className="glass glass-btn hidden">Invite others to watch</button></div>
      <div className="hud hud-bottom">
        <div className="dock glass">
          <div className="playback-controls">
            <button id="freeze-btn" className="primary" disabled>Freeze</button>
            <button id="live-btn" className="secondary" disabled>Back to live</button>
          </div>
          <span className="sep" aria-hidden="true" />
          <button id="arrow-tool" className="tool-button selected" aria-pressed="true">Arrow</button>
          <button id="draw-tool" className="tool-button" aria-pressed="false">Draw</button>
          <button id="undo-expert" className="secondary" disabled>Undo</button>
          <span className="sep" aria-hidden="true" />
          <button id="clear-expert" className="secondary" disabled>Clear all</button>
        </div>
      </div>
    </section>
    <audio id="remote-audio" autoPlay playsInline />
  </>
}
