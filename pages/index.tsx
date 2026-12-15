import {useEffect, useState} from 'react'
import Head from 'next/head'
import qrcode from 'qrcode-generator'
import {currentUser, logout, type User} from '@/lib/session'
import {invitationLink} from '@/src/share-link.js'
import {RoomCodeForm} from '@/components/room-code-form'
import mobile from '@/locales/mobile.json'

function HomeActions({isComputer}: {isComputer: boolean}) {
  return <div className="home-actions">{isComputer
    ? <><a key="room" className="primary" href="/create">Create room</a><a key="camera" className="secondary" href="/phone.html">Share my camera</a></>
    : <><a key="camera" className="primary" href="/phone.html">Share my camera</a><a key="room" className="secondary" href="/create">Create room</a></>}</div>
}

export default function HomePage() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  const [qrSvg, setQrSvg] = useState<string | null>(null)
  const [lanSetup, setLanSetup] = useState(false)
  const [isComputer, setIsComputer] = useState(false)
  useEffect(() => { setIsComputer(!matchMedia('(pointer: coarse)').matches) }, [])
  useEffect(() => { currentUser().then(setUser) }, [])
  useEffect(() => {
    let active = true
    let revision = 0
    let lastLink = ''
    async function loadQr() {
      const request = ++revision
      try {
        const link = await invitationLink('/phone.html')
        if (!active || request !== revision || link === lastLink) return
        const qr = qrcode(0, 'M')
        qr.addData(link)
        qr.make()
        setQrSvg(qr.createSvgTag({margin: 8, scalable: true}))
        lastLink = link
        setLanSetup(process.env.NODE_ENV === 'development' && location.protocol === 'http:' &&
          new URL(link).port === String(Number(location.port) + 1) && /^https:\/\/[\d.]+:/.test(link))
      } catch {
        // A phone cannot reach the computer's loopback address.
        if (active && request === revision) {
          lastLink = ''
          setQrSvg(null)
        }
      }
    }
    void loadQr()
    // Restarting the tunnel can change the address.
    if (process.env.NODE_ENV === 'development') window.addEventListener('focus', loadQr)
    return () => {
      active = false
      window.removeEventListener('focus', loadQr)
    }
  }, [])
  const signOut = async () => { await logout(); setUser(null) }

  return <>
    <Head><title>PointHereAr · Remote guidance in the browser</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <div className="home">
      <header className="site-nav">
        <a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a>
        <nav className="home-nav-links" aria-label="Main navigation">
          <a className="home-anchor" href="#who">Who it's for</a><a className="home-anchor" href="#features">Features</a><a className="home-anchor" href="#privacy">Privacy</a><a className="home-anchor" href="#faq">FAQ</a>
          {user === null && <a href="/login">Sign in</a>}
          {user && <span className="who home-account">{user.role === 'admin' && <a className="nav-pill" href="/admin">Dashboard</a>}<a className="home-username" href="/account">{user.username}</a><button type="button" className="nav-button" onClick={signOut}>Sign out</button></span>}
        </nav>
      </header>
      <main>
        <div className="home-wrap">
          <div className="home-hero" id="home-hero">
            <div>
              <h1>See their view.<br />Point right at it.</h1>
              <p className="home-intro">They share their phone camera; you freeze the image and tap. <b>Arrows stay anchored to real objects</b> as the phone moves.</p>
              <HomeActions isComputer={isComputer} />
              <p className="home-hint">Create a room and choose to share your camera or watch and annotate. Camera sharing needs a phone.</p>
              <RoomCodeForm label="Have a room code?" />
            </div>
            <div className="home-visual">
              <div className="home-duo">
                <div className="home-screen"><img src="/showcase/viewer.webp" alt="Viewer's computer with an arrow on the frozen image" /></div>
                <div className="home-phone"><img src="/showcase/phone-arrow.webp" alt="Phone camera with the arrow on the screw" /></div>
              </div>
              {qrSvg && <div className="home-qr-card">
                <div className="home-qr" role="img" aria-label="Scan to open the camera sharing page" dangerouslySetInnerHTML={{__html: qrSvg}} />
                <div><b>Open on your phone</b>
                  {lanSetup ? <a href="/mobile-setup">{mobile.link[0]}<br /><span lang="zh-CN">{mobile.link[1]}</span></a> : <span>Scan to share your camera</span>}
                </div>
              </div>}
            </div>
          </div>

          <section id="who">
            <h2>Who it's for</h2>
            <p className="home-lead"><b>For the moments a call isn't enough.</b> Voice and photos show roughly what's wrong, not which part or which way to turn it.</p>
            <div className="home-audience">
              <div className="home-who">
                <div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l9-7 9 7"/><path d="M5.5 9.5V20h13V9.5"/><path className="m" d="M10 20v-5h4v5"/></svg></div>
                <small>Family and friends</small>
                <q>Is it the round button or the one next to it?</q>
                <span>Help your parents reset the router or set up a new TV without making the trip.</span>
              </div>
              <div className="home-who">
                <div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l9-4 9 4v9l-9 4-9-4z"/><path d="M3 8l9 4 9-4M12 12v9"/><path className="m" d="M7.5 6l9 4"/></svg></div>
                <small>Product setup</small>
                <q>Which hole does this screw go in?</q>
                <span>Walk a customer through assembly while they hold the parts.</span>
              </div>
              <div className="home-who">
                <div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17v-4a8 8 0 0 1 16 0v4"/><rect x="3" y="14" width="4" height="6"/><rect x="17" y="14" width="4" height="6"/><path className="m" d="M19 20c0 1.5-2 2-5 2"/></svg></div>
                <small>After-sales support</small>
                <q>Is the light on the left blinking?</q>
                <span>See the problem on their device, then point at the part to check.</span>
              </div>
            </div>
          </section>

          <section id="how">
            <h2>How it works</h2>
            <p className="home-lead"><b>Three steps, all in the browser.</b> Nothing to install on either side.</p>
            <ol className="home-steps">
              <li><span className="home-n">Step 1</span><b>They share their camera</b>Open the invite link on a phone and allow sharing. Live video and voice start.</li>
              <li><span className="home-n">Step 2</span><b>You freeze and tap</b>Pause your view, then place an arrow or draw a line on the still image.</li>
              <li><span className="home-n">Step 3</span><b>The mark stays put</b>The arrow shows up on their camera and stays on the object as the phone moves.</li>
            </ol>
          </section>

          <section id="features">
            <h2>Features</h2>
            <p className="home-lead"><b>Everything happens on one page.</b> Video, voice and the arrows you place.</p>
            <div className="home-values">
              <div className="home-value"><svg viewBox="0 0 48 48" aria-hidden="true"><path className="p" d="M14 30h20v12H14z"/><path d="M10 26l14-10 14 10v18H10z"/><path d="M10 26l14 10 14-10"/><circle cx="36" cy="14" r="6"/><path d="M33.5 14l2 2 3.5-3.5"/></svg><div><h3>Invite and consent</h3><p>Invited people join with a link or code, no account needed. They see nothing until the phone says yes.</p></div></div>
              <div className="home-value"><svg viewBox="0 0 48 48" aria-hidden="true"><path className="p" d="M8 16h22v18H8z"/><rect x="8" y="16" width="22" height="18"/><path d="M30 22l10-6v18l-10-6"/><path d="M14 40c2 2 8 2 10 0"/></svg><div><h3>Live video and voice</h3><p>See their camera and talk both ways on one page, even across different networks.</p></div></div>
              <div className="home-value"><svg viewBox="0 0 48 48" aria-hidden="true"><rect x="8" y="10" width="32" height="26"/><path className="p" d="M20 16h8v14h-8z"/><path d="M21 16v14M27 16v14"/><path d="M24 36v6M18 42h12"/></svg><div><h3>Freeze and point</h3><p>Freeze your view while their camera keeps running, then place an arrow or draw around something.</p></div></div>
              <div className="home-value"><svg viewBox="0 0 48 48" aria-hidden="true"><path className="p" d="M10 34l14 6 14-6-14-6z"/><path d="M10 34l14 6 14-6-14-6z"/><path className="m" d="M24 8v20M18 22l6 6 6-6"/></svg><div><h3>Marks that stay on objects</h3><p>Arrows are pinned to the real thing, not the screen, so they stay put as the phone moves.</p></div></div>
              <div className="home-value"><svg viewBox="0 0 48 48" aria-hidden="true"><circle className="p" cx="18" cy="18" r="6"/><circle cx="18" cy="18" r="6"/><circle cx="32" cy="20" r="5"/><path d="M8 38c1.5-6 5.5-9 10-9s8.5 3 10 9"/><path d="M28 30c4 0 8 2.5 9.5 8"/></svg><div><h3>Several people, one camera</h3><p>Up to three viewers. Approve the first, then others with the link join automatically. You can require approval for each new viewer.</p></div></div>
              <div className="home-value"><svg viewBox="0 0 48 48" aria-hidden="true"><path className="p" d="M24 12a12 12 0 1 1-8.5 3.5L24 24z"/><path d="M36 24a12 12 0 1 1-3.5-8.5"/><path d="M36 10v7h-7"/></svg><div><h3>Picks up where it left off</h3><p>A short network drop reconnects by itself, with the arrows and voice still there.</p></div></div>
            </div>
          </section>
        </div>

        <div className="home-stats"><div className="home-wrap">
          <div className="home-stat"><strong>1<em>tap</em></strong><span>to place an arrow on the frozen view</span></div>
          <div className="home-stat"><strong>3<em>viewers</em></strong><span>can watch one camera together</span></div>
          <div className="home-stat"><strong>15<em>min</em></strong><span>before an unused invite link closes</span></div>
          <div className="home-stat"><strong>5<em>min</em></strong><span>to rejoin after a dropped connection</span></div>
        </div></div>

        <div className="home-wrap">
          <section id="privacy">
            <h2>Privacy and security</h2>
            <p className="home-lead"><b>The phone stays in charge.</b> Nothing is shared without a yes, and nothing is recorded.</p>
            <div className="home-trust">
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path className="m" d="M9 12l2.2 2.2L15 10.5"/></svg></div><p><b>You control sharing</b>Nothing is shared before your first approval. Others with the link then join automatically; turn on “Ask before new viewers join” to approve each newcomer.</p></div>
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12"/><path d="M16 10l5-3v10l-5-3"/><path className="m" d="M3 3l18 18"/></svg></div><p><b>Never recorded</b>Video and voice go between browsers and aren't stored on the server.</p></div>
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path className="m" d="M12 14v3"/></svg></div><p><b>HTTPS everywhere</b>Every page and connection is encrypted. Passwords and sign-in sessions are stored only as hashes.</p></div>
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path className="m" d="M12 7v5l3.5 2"/></svg></div><p><b>Links that expire</b>Invites close after 15 minutes, and repeated wrong room codes are blocked.</p></div>
            </div>
          </section>

          <section id="devices" className="home-devices">
            <h3 className="home-sub">Works on</h3>
            <div className="home-device-row">
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2"/><path className="m" d="M11 18.5h2"/></svg></div><p><b>iPhone</b>Safari, to share the camera</p></div>
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2"/><path className="m" d="M11 18.5h2"/></svg></div><p><b>Android</b>Chrome, to share the camera</p></div>
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12"/><path d="M8 20h8M12 16v4"/><path className="m" d="M12 7v4M10.5 9.5L12 11l1.5-1.5"/></svg></div><p><b>Any computer</b>Chrome, Edge, Safari or Firefox, to watch and point</p></div>
              <div><div className="home-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19h14"/><path className="m" d="M4 4l16 16"/></svg></div><p><b>No app</b>Nothing to download on either side</p></div>
            </div>
          </section>

          <section id="faq">
            <h2>Common questions</h2>
            <div className="home-faq">
              <details open={true}><summary>Is the video recorded?</summary><p>No. Video and voice go between the browsers and are never stored on our server. Only account details are saved.</p></details>
              <details><summary>Why does an arrow drift on a blank wall?</summary><p>Arrows hold their place by tracking visible detail near them. A plain wall has little detail to track, so the arrow may slide. Point at something with texture for the best result.</p></details>
              <details><summary>Which phones and browsers work?</summary><p>Safari on iPhone and Chrome on Android. Viewing works in any modern browser on a phone or computer.</p></details>
              <details><summary>Does it work if we're on different networks?</summary><p>Yes. When a direct connection isn't possible, video and voice go through our relay server.</p></details>
            </div>
          </section>

          <div className="home-cta">
            <h2>Ready to point at it?</h2>
            <HomeActions isComputer={isComputer} />
          </div>
        </div>
      </main>
      <footer><div className="home-wrap"><span>© 2026 PointHereAr · Course project</span><span><a href="/terms">Terms</a><a href="/privacy">Privacy</a></span></div></footer>
    </div>
  </>
}
