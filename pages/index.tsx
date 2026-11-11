import {useEffect, useState} from 'react'
import Head from 'next/head'
import {currentUser, logout, type User} from '@/lib/session'

export default function HomePage() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  useEffect(() => { currentUser().then(setUser) }, [])
  const signOut = async () => { await logout(); setUser(null) }

  return <>
    <Head><title>PointHereAr · Remote guidance in the browser</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a>{user === null && <a href="/login">Sign in</a>}{user && <span className="who"><a href="/account">{user.username}</a><button type="button" className="nav-button" onClick={signOut}>Sign out</button></span>}</header>
    <main className="home">
      <h1>See the scene remotely,<br />point right at it.</h1>
      <p className="home-intro">They film with their phone; you pause the view and tap. <b>The arrow stays on the real object</b>, even as the phone moves.</p>
      <div className="home-actions"><a className="primary" href="/phone.html">Open phone camera</a><a className="secondary" href="/expert.html?create=1">Create room</a></div>
      <p className="home-action-hint">Film with a phone, or create a room on a computer and send the camera invite link to a phone.</p>
      <ol className="home-steps">
        <li><b>They film with their phone</b>Open the camera and share live video and voice.</li>
        <li><b>You pause and tap</b>Place an arrow on the paused view, or draw a line.</li>
        <li><b>Marks stay on the object</b>Arrows remember their spot from nearby detail; they may drift on blank walls.</li>
      </ol>
    </main>
  </>
}
