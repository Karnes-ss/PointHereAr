const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

export async function invitationLink(path) {
  let origin = location.origin
  if (localHosts.has(location.hostname)) {
    let response
    try { response = await fetch('/api/share-origin', {cache: 'no-store'}) } catch {}
    if (!response?.ok) throw new Error('公网链接尚未开启，请先启动 HTTPS 测试入口')
    const configured = (await response.json()).origin
    if (!configured || new URL(configured).protocol !== 'https:') {
      throw new Error('公网链接尚未开启，请先启动 HTTPS 测试入口')
    }
    origin = configured
  }
  return new URL(path, origin).href
}
