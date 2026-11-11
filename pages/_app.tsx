import type {AppProps} from 'next/app'
import '../src/tailwind.css'
import '../src/style.css'
import {WechatNotice} from '@/components/wechat-notice'

export default function App({Component, pageProps}: AppProps) {
  return <><WechatNotice /><Component {...pageProps} /></>
}
