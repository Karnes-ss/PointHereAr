import Head from 'next/head'

// Placeholder until the real agreement text is written; it says so plainly instead of showing invented terms
export function LegalPage({title}: {title: string}) {
  return <>
    <Head><title>{`${title} · PointHereAr`}</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a></header>
    <main className="legal">
      <h1>{title}</h1>
      <p>正文还在整理，正式上线前会在这里公布。</p>
      <p>现在这个演示版本保存用户名、密码散列、账号角色、注册和最近登录时间、停用状态，以及登录会话的令牌散列和到期时间；临时密码只保存散列、到期和使用状态。相机画面和语音只用于通话，服务器只负责转发，不会保存。</p>
      <p>普通用户可在账号页自助注销，删除账号及登录会话，并结束自己创建的房间。管理员账号请联系其他管理员处理。房间在服务器内存中，标注在相机端浏览器内存中，浏览器中的标注在清除或关闭页面后释放。</p>
    </main>
  </>
}
