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
    if (!/^[A-Z2-9]{6}$/.test(code)) return setRoomError('房间码是 6 位字母或数字，请检查一下')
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
    <Head><title>打开相机 · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" /></Head>
    <canvas id="camera" />
    {needsLogin && <div className="startup"><h1>登录后才能创建房间</h1><a className="primary" href="/login?next=/phone.html">去登录</a><form onSubmit={joinRoom}><label htmlFor="phone-join-code">我有房间码</label><div className="join-line"><input id="phone-join-code" className="input" aria-label="房间码" maxLength={6} value={roomCode} onChange={event => setRoomCode(event.target.value)} placeholder="输入 6 位房间码" /><button className="secondary" type="submit">加入房间</button></div>{roomError && <p role="alert">{roomError}</p>}</form></div>}
    <div className={`phone-shell${needsLogin ? ' hidden' : ''}`}>
      <header className="topbar"><div className="strip glass"><span className="eyebrow">PointHereAr <span id="mode-badge" /></span><strong id="phone-mode-label">共享现场</strong></div><span className="strip glass"><span id="tracking-pill" className="pill">相机未开启</span></span></header>
      <details id="phone-viewers" className="member-panel glass"><summary id="phone-viewer-count">0 人在看</summary><div id="phone-viewer-list" /></details>
      <div id="camera-off" className="camera-off hidden" aria-live="polite"><div className="camera-off-box"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 2l20 20" /><path d="M7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16" /><path d="M9.5 4h5L17 7h3a2 2 0 0 1 2 2v7.5" /><path d="M14.12 15.12a3 3 0 1 1-4.24-4.24" /></svg><span>相机未开启</span></div><p>同意之前，对方看不到你的任何画面</p></div>
      <div id="startup" className="startup"><h1>打开相机，共享现场</h1><p>拍摄需要操作的物品，对方可以看画面、语音沟通并标注位置。</p><button id="start-ar" className="primary" disabled>正在准备相机…</button><button id="start-sim" className="secondary hidden">桌面模拟</button><small id="secure-warning" /></div>
      <div className="phone-bottom glass thick">
        <div className="room-line"><span>房间码<strong id="room-code">生成中</strong></span><button id="copy-link" className="text-button" disabled>复制邀请链接</button></div>
        <div id="join-request" className="join-request hidden"><span id="join-request-text">对方想看你的画面，允许吗？</span><ul className="perms" aria-label="允许后对方可以"><li>看到你的相机实时画面</li><li>和你语音通话</li><li>在画面上放箭头、画线指出位置</li></ul><div className="button-line"><button id="approve-join" className="primary">允许共享并打开相机</button><button id="reject-join" className="secondary">拒绝</button></div></div>
        <div id="phone-status">正在创建房间…</div><div id="phone-lock-status" className="hidden" role="status" /><div id="audio-status" className="audio-status">麦克风还没打开</div>
        <div className="button-line"><button id="retry-media-phone" className="secondary hidden">重新连接</button><button id="retry-mic-phone" className="secondary hidden">开启麦克风</button><button id="mute-phone" className="secondary" disabled>静音</button><button id="clear-phone" className="secondary" disabled>清除标注</button><button id="end-phone" className="end" disabled>结束</button></div>
      </div>
      <audio id="remote-audio" autoPlay playsInline />
      <div id="freeze-banner" className="freeze-banner glass hidden">对方正在标注，请先别动手机</div>
    </div>
  </>
}
