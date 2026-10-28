const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

export async function invitationLink(path) {
  let origin = location.origin
  if (localHosts.has(location.hostname)) {
    let response
    try { response = await fetch('/api/share-origin', {cache: 'no-store'}) } catch {}
    if (!response?.ok) throw new Error('还没有手机能打开的地址：需要先配置 HTTPS 公网地址')
    const configured = (await response.json()).origin
    if (!configured || new URL(configured).protocol !== 'https:') {
      throw new Error('还没有手机能打开的地址：需要先配置 HTTPS 公网地址')
    }
    origin = configured
  }
  return new URL(path, origin).href
}
