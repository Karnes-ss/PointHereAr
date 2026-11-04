import {useEffect, useState} from 'react'
import Head from 'next/head'
import {currentUser, logout, type User} from '@/lib/session'

export default function HomePage() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  useEffect(() => { currentUser().then(setUser) }, [])
  const signOut = async () => { await logout(); setUser(null) }

  return <>
    <Head><title>PointHereAr · 浏览器空间指导</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a>{user === null && <a href="/login">登录</a>}{user && <span className="who"><a href="/account">{user.username}</a><button type="button" className="nav-button" onClick={signOut}>退出登录</button></span>}</header>
    <main className="home">
      <h1>远程看现场，<br />直接指出位置。</h1>
      <p className="home-intro">对方用手机拍现场，你暂停画面、在上面点一下。<b>箭头会尽量留在实物上</b>，手机移动后也不跑。</p>
      <div className="home-actions"><a className="primary" href="/phone.html">手机打开相机</a><a className="secondary" href="/expert.html?create=1">创建房间</a></div>
      <p className="home-action-hint">用手机拍摄现场；在电脑上创建房间后，可把相机邀请链接发到手机。</p>
      <ol className="home-steps">
        <li><b>对方用手机拍现场</b>打开相机，共享实时画面和语音。</li>
        <li><b>你暂停画面，点一下</b>在暂停的画面上放箭头，或画一条线。</li>
        <li><b>标注留在实物附近</b>箭头靠周围的细节记住位置，对着白墙时容易偏。</li>
      </ol>
      <p className="hint">演示版本 · 空间定位效果请以手机实测为准</p>
    </main>
  </>
}
