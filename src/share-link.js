const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

export async function invitationLink(path) {
  let origin = location.origin
  if (localHosts.has(location.hostname)) {
    let response
    try { response = await fetch('/api/share-origin', {cache: 'no-store'}) } catch {}
    if (!response?.ok) throw new Error('No address a phone can open yet: set up a public HTTPS address first')
    const configured = (await response.json()).origin
    if (!configured || new URL(configured).protocol !== 'https:') {
      throw new Error('No address a phone can open yet: set up a public HTTPS address first')
    }
    origin = configured
  }
  return new URL(path, origin).href
}
