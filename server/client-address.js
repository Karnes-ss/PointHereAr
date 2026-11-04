// Only enable this behind our own proxy, with the application port kept private.
export function clientAddress(req) {
  if (process.env.TRUST_PROXY === '1') {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()
    if (forwarded) return forwarded
  }
  return req.socket.remoteAddress || ''
}

export function isSecure(req) {
  if (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-proto']) {
    return String(req.headers['x-forwarded-proto']).trim().toLowerCase() === 'https'
  }
  return !!req.socket.encrypted
}
