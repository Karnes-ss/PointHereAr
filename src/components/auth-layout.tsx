import {Brand} from '@/components/brand'
import {useEffect, useRef, type ReactNode} from 'react'
import Head from 'next/head'

// Sign-in and register share one frame: a looping three-beat demo on the left, a white card on gray at the right.
// The demo is drawn on a fixed 560 x 800 board and scaled to cover the panel, so the arrow always lands on the screw.
function Demo() {
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = panel.current
    if (!element) return
    const fit = () => element.style.setProperty('--k', String(Math.max(element.clientWidth / 560, element.clientHeight / 800)))
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return <div className="auth-demo" ref={panel}>
    <div className="auth-board" aria-hidden="true">
      <div className="auth-photo" />
      <div className="auth-scrim" />
      <svg className="auth-gesture" viewBox="0 0 560 800"><circle cx="340" cy="451" r="8" /><path d="M340 443 L326 403 L354 403 Z" /></svg>
      <div className="auth-marker"><div className="auth-drop">
        <svg viewBox="0 0 40 80"><rect x="17.12" y="29.2" width="5.76" height="31.2" /><polygon points="9.2,58.6 30.8,58.6 20,76.6" /><circle className="tip" cx="20" cy="74.1" r="4.08" /></svg>
        <span className="auth-badge">1</span>
      </div></div>
      <div className="auth-flash" />
    </div>
    <Brand className="auth-brand" />
    <div className="auth-story" aria-hidden="true">
      <div className="auth-bars"><i /><i /><i /></div>
      <div className="auth-caps"><p>They share their camera</p><p>You freeze the image and tap the spot</p><p>The arrow stays on the screw as the phone moves</p></div>
    </div>
  </div>
}

export function AuthLayout({title, children}: {title: string, children: ReactNode}) {
  return <>
    <Head><title>{`${title} · PointHereAr`}</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <div className="auth">
      <Demo />
      <main className="auth-side"><section className="auth-card">{children}</section></main>
    </div>
  </>
}

export function Agreement({checked, onChange}: {checked: boolean, onChange: (value: boolean) => void}) {
  return <label className="agree">
    <input id="agree" type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
    <span className="check" aria-hidden="true" />
    <span>I have read and accept the <a href="/terms" target="_blank" rel="noreferrer">Terms of Service</a> and <a href="/privacy" target="_blank" rel="noreferrer">Privacy Policy</a></span>
  </label>
}
