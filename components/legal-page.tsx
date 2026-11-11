import Head from 'next/head'
import type {ReactNode} from 'react'
import {isPlaceholder, legal} from '@/components/legal-info'

// One fact from legal-info; unfilled values stand out on the page
export function Fact({name}: {name: keyof typeof legal}) {
  const value = legal[name]
  return isPlaceholder(value) ? <mark className="legal-gap">{value}</mark> : <>{value}</>
}

export function LegalPage({title, children}: {title: string, children: ReactNode}) {
  return <>
    <Head><title>{`${title} · PointHereAr`}</title><meta name="viewport" content="width=device-width,initial-scale=1" /></Head>
    <header className="site-nav"><a className="brand" href="/"><span className="mark" aria-hidden="true" />PointHereAr</a></header>
    <main className="legal">
      <h1>{title}</h1>
      <p className="legal-date">Effective date: <Fact name="effectiveDate" /></p>
      {children}
    </main>
  </>
}
