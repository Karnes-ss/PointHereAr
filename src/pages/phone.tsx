import {Wordmark} from '@/components/brand'
import {useEffect, useState} from 'react'
import {RoomCodeForm} from '@/components/room-code-form'
import {currentUser, passwordUrl} from '@/lib/session'
import Head from 'next/head'

export default function PhonePage() {
  const [needsLogin, setNeedsLogin] = useState(false)
  useEffect(() => {
    let active = true
    document.body.classList.add('phone-page')
    const launch = () => { if (active) void import('../client/phone/index.js') }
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
    {needsLogin && <div className="startup"><h1>Sign in to create a room</h1><a className="primary" href="/login?next=/phone.html">Sign in</a><RoomCodeForm label="I have a room code" /></div>}
    <div className={`phone-shell${needsLogin ? ' hidden' : ''}`}>
      <header className="topbar"><div className="strip glass"><span className="eyebrow"><Wordmark /> <span id="mode-badge" /></span><strong id="phone-mode-label">Camera off</strong></div><span className="strip glass"><span id="tracking-pill" className="pill">Camera off</span></span></header>
      <details id="phone-viewers" className="member-panel glass"><summary id="phone-viewer-count">0 watching</summary><div id="phone-viewer-list" /><label className="ask-each"><input id="ask-each" type="checkbox" />Ask before new viewers join</label></details>
      <div id="camera-off" className="camera-off hidden" aria-live="polite"><div className="camera-off-box"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 2l20 20" /><path d="M7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16" /><path d="M9.5 4h5L17 7h3a2 2 0 0 1 2 2v7.5" /><path d="M14.12 15.12a3 3 0 1 1-4.24-4.24" /></svg><span>Camera off</span></div><p>They see nothing until you allow it</p></div>
      <div id="startup" className="startup"><h1>Share your camera</h1><p>Open a preview on this phone. Allow camera access if asked. Viewers see and hear you only after you allow sharing.</p><button id="start-ar" className="primary" disabled>Preparing camera…</button><button id="start-sim" className="secondary hidden">Desktop simulation</button><small id="secure-warning" /></div>
      <div id="phone-controls-panel" className="phone-bottom glass thick" data-collapsed="false">
        <div id="join-toast" className="join-toast hidden" role="status" aria-live="polite" />
        <div className="phone-controls-header">
        <div className="room-line"><span>Room code<strong id="room-code">Not created</strong></span><button id="copy-link" className="text-button" disabled>Copy viewer link</button></div>
          <button id="phone-controls-toggle" className="phone-controls-toggle" type="button" aria-expanded="true" aria-controls="phone-controls-content" aria-label="Hide controls"><span id="phone-controls-toggle-label">Hide controls</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></button>
        </div>
        <div id="phone-controls-content" className="phone-controls-content">
        <div id="join-request" className="join-request hidden"><span id="join-request-text">Someone wants to see your camera. Allow?</span><ul className="perms" aria-label="Once allowed, they can"><li>See your live camera view</li><li>Talk with you</li><li>Point things out with arrows and lines</li></ul><p id="join-request-later" className="join-later">After this, others with your link join without asking. You can change this in the viewer list.</p><div className="button-line"><button id="approve-join" className="primary">Allow & open camera</button><button id="reject-join" className="secondary">Decline</button></div></div>
        <div id="phone-status">Preparing camera…</div><div id="phone-lock-status" className="hidden" role="status" /><div id="audio-status" className="audio-status">Microphone off</div>
        <div className="button-line"><button id="retry-camera" className="secondary hidden">Refresh camera</button><button id="retry-media-phone" className="secondary hidden">Reconnect</button><button id="retry-mic-phone" className="secondary hidden">Turn on microphone</button><button id="mute-phone" className="secondary" disabled>Mute</button><button id="clear-phone" className="secondary" disabled>Clear all</button><button id="end-phone" className="end" disabled>End room</button><a id="manage-rooms" className="secondary hidden" href="/expert.html">My rooms</a></div>
        </div>
      </div>
      <audio id="remote-audio" autoPlay playsInline />
      <div id="freeze-banner" className="freeze-banner glass hidden">They’re annotating. Hold your phone still</div>
    </div>
  </>
}
