import Head from 'next/head'

// Placeholder until the real agreement text is written; it says so plainly instead of showing invented terms
export function LegalPage({title}: {title: string}) {
  return <>
    <Head><title>{`${title} · PointHereAr`}</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a></header>
    <main className="legal">
      <h1>{title}</h1>
      <p>正文还在整理，正式上线前会在这里公布。</p>
      <p>现在这个演示版本只保存你的用户名和加密后的密码，用来登录；相机画面和语音只用于这次通话，服务器只负责转发，不会保存。</p>
    </main>
  </>
}
