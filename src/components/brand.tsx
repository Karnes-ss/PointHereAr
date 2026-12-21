export function Wordmark() {
  return <img className="wordmark" src="/brand/wordmark.svg" alt="PointHereAr" width="142" height="25" />
}

export function Brand({className}: {className?: string}) {
  return <a className={className ? `brand ${className}` : 'brand'} href="/"><Wordmark /></a>
}
