import type {AppProps} from 'next/app'
import '../styles/tailwind.css'
import '../styles/style.css'
import {WechatNotice} from '@/components/wechat-notice'

export default function App({Component, pageProps}: AppProps) {
  return <><WechatNotice /><Component {...pageProps} /></>
}
