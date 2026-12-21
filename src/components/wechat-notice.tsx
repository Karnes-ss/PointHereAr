import {useEffect, useState} from 'react'

// WeChat's built-in browser warns about bare-IP links and handles the AR camera poorly; point people
// to a real browser. Decided after mount so the server-rendered page stays the same for everyone.
export function WechatNotice() {
  const [show, setShow] = useState(false)
  useEffect(() => { setShow(/MicroMessenger/i.test(navigator.userAgent)) }, [])
  if (!show) return null
  return <div className="wechat-notice" role="alert">
    <span>The camera and voice may not work inside WeChat. Tap <b>···</b> at the top right and choose <b>Open in Browser</b>.</span>
    <button type="button" onClick={() => setShow(false)}>Got it</button>
  </div>
}
