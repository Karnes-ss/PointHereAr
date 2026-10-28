import type {AppProps} from 'next/app'
import '../src/tailwind.css'
import '../src/style.css'

export default function App({Component, pageProps}: AppProps) {
  return <Component {...pageProps} />
}
