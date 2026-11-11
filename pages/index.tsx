import {useEffect, useState} from 'react'
import Head from 'next/head'
import {currentUser, logout, type User} from '@/lib/session'

export default function HomePage() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  useEffect(() => { currentUser().then(setUser) }, [])
  const signOut = async () => { await logout(); setUser(null) }

  return <>
    <Head><title>PointHereAr · Remote guidance in the browser</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a>{user === null && <a href="/login">Sign in</a>}{user && <span className="who">{user.role === 'admin' && <a className="nav-pill" href="/admin">Dashboard</a>}<a href="/account">{user.username}</a><button type="button" className="nav-button" onClick={signOut}>Sign out</button></span>}</header>
    <main className="home">
      <h1>See their view.<br />Point right at it.</h1>
      <p className="home-intro">They share their phone camera; you freeze the image and tap. <b>Arrows stay anchored to real objects</b> as the phone moves.</p>
      <div className="home-actions"><a className="primary" href="/phone.html">Share my camera</a><a className="secondary" href="/expert.html?create=1">Create room</a></div>
      <p className="home-action-hint">On a phone, share your camera. On a computer, create a room and send the invite link to a phone.</p>
      <ol className="home-steps">
        <li><b>They share their camera</b>Live video and voice from their phone.</li>
        <li><b>You freeze and tap</b>Place an arrow on the frozen image, or draw a line.</li>
        <li><b>Annotations stay in place</b>Arrows anchor to nearby detail; they may drift on blank walls.</li>
      </ol>
    </main>
  </>
}
