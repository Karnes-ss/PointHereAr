import {useEffect, useState} from 'react'

// WeChat's built-in browser warns about bare-IP links and handles the AR camera poorly; point people
// to a real browser. Decided after mount so the server-rendered page stays the same for everyone.
export function WechatNotice() {
  const [show, setShow] = useState(false)
  useEffect(() => { setShow(/MicroMessenger/i.test(navigator.userAgent)) }, [])
  if (!show) return null
  return <div className="wechat-notice" role="alert">
    <span>微信里相机和语音可能用不了。请点右上角 <b>···</b>，选择<b>“在浏览器中打开”</b>。</span>
    <button type="button" onClick={() => setShow(false)}>知道了</button>
  </div>
}
