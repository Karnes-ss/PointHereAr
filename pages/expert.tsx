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
    <Head><title>查看与标注 · PointHereAr</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a><span className="who"><span>{user?.username || '以访客身份加入'}</span>{user && <button type="button" className="nav-button" onClick={signOut}>退出登录</button>}</span></header>
    <main className="lobby">
      <section className="inv">
        <div className="inv-head"><h1 id="lobby-title">查看与标注</h1><span id="peer-status" className="pill">还没创建房间</span></div>
        <p id="lobby-sub" className="sub">创建房间后，把二维码或链接发给对方；对方用手机打开相机，你在画面上标出位置。</p>
        <div id="invite-info" className="invite-info hidden">
          <div className="qr"><div id="invite-qr" className="qr-box" role="img" aria-label="相机邀请链接的二维码" /><span>用手机相机扫一扫</span></div>
          <div>
            <div className="lbl">房间码</div>
            <strong id="invite-code" className="code" />
            <div className="lbl">相机邀请链接</div>
            <div className="linkrow"><span id="invite-link" className="link-box">正在生成链接…</span><button id="copy-phone-link" className="primary">复制链接</button></div>
            <span className="invite-hint">对方用手机打开链接，核对房间码一样后点“允许共享”</span>
            <button id="invite-more-lobby" className="secondary hidden">邀请其他人一起看</button>
          </div>
          <ol id="invite-steps" className="steps" data-step="2"><li>房间已创建</li><li>对方打开链接</li><li>允许后进入全屏</li></ol>
          <p className="fine">对方点“允许共享”之前，你看不到对方的任何画面。<span id="invite-expiry">邀请创建后 15 分钟内有效。</span></p>
        </div>
        <button id="create-room" className="primary create-room" disabled>创建房间</button>
        <details className="join-existing"><summary>已有房间码？</summary><div className="join-line"><input id="room-input" aria-label="房间码" maxLength={6} placeholder="输入 6 位房间码" autoComplete="off" /><button id="join-btn" className="secondary" disabled>加入房间</button></div></details>
        <div id="my-rooms" className="my-rooms hidden"><div className="lbl">我开的房间</div><ul id="my-rooms-list" /></div>
      </section>
    </main>
    <div className="status-bar thick" role="status" aria-live="polite">
      <p id="expert-status">创建房间或输入房间码</p><button id="retry-media-expert" className="secondary hidden">重新连接</button>
      <div className="audio-line"><button id="enable-mic-expert" className="secondary" disabled>开启语音</button><button id="mute-expert" className="secondary" disabled>静音</button><span id="audio-status" className="audio-status">点击“开启语音”以允许麦克风</span></div>
    </div>
    <p className="lobby-note">箭头靠周围的细节记住位置。对着白墙、纯色桌面时容易偏，可以让对方多拍进一些周围的东西。</p>
    <section className="viewer" aria-label="对方的现场画面">
      <canvas id="ambient" className="ambient" aria-hidden="true" />
      <div id="image-stage" className="image-stage"><video id="live-video" className="hidden" autoPlay playsInline muted /><img id="relay-frame" alt="现场画面" className="hidden" /><div id="freeze-stage" className="freeze-stage hidden"><img id="freeze-image" alt="暂停的现场画面" /><canvas id="annotation-overlay" aria-label="在暂停的画面上放箭头或画线" /><div id="freeze-sync" className="freeze-sync glass thick hidden">正在获取清晰画面，可以先点位置，到了会自动放上去</div></div><div id="empty-state" className="empty-state">等待对方打开相机</div></div>
      <div className="hud hud-top"><span className="strip glass"><i className="dot good" /><span id="video-status">还没有画面</span></span><span className="hud-right"><span id="session-code" className="strip glass" /><button id="reset-zoom" className="glass glass-btn hidden" disabled>还原</button><button id="fullscreen-btn" className="glass glass-btn">全屏</button><button id="leave-room" className="end">离开</button><button id="end-room" className="end hidden">结束房间</button></span></div>
      <div className="viewer-members"><details id="expert-viewers" className="member-panel glass"><summary id="expert-viewer-count">0 人在看</summary><div id="expert-viewer-list" /></details><span id="annotation-owner" className="strip glass hidden" role="status" /><button id="invite-more-session" className="glass glass-btn hidden">邀请其他人一起看</button></div>
      <div className="hud hud-bottom"><div className="dock glass"><button id="freeze-btn" className="primary" disabled>暂停画面</button><span className="sep" aria-hidden="true" /><button id="arrow-tool" className="tool-button selected" aria-pressed="true">箭头</button><button id="draw-tool" className="tool-button" aria-pressed="false">画笔</button><button id="undo-expert" className="secondary" disabled>撤销</button><button id="live-btn" className="secondary" disabled>返回实时画面</button><span className="sep" aria-hidden="true" /><button id="clear-expert" className="secondary" disabled>清除所有标注</button></div></div>
    </section>
    <audio id="remote-audio" autoPlay playsInline />
  </>
}
