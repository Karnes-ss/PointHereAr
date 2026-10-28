import {WebSocket} from 'ws'

export function roomSocket(origin, query, cookie) {
  const ws = new WebSocket(`${origin}/ws?${query}`, cookie ? {headers: {Cookie: cookie}} : {})
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(data.toString())))
  return {
    ws, messages,
    send(message) { ws.send(JSON.stringify(message)) },
    async take(type, timeout = 5000) {
      const until = Date.now() + timeout
      while (Date.now() < until) {
        const index = messages.findIndex(message => message.type === type)
        if (index >= 0) return messages.splice(index, 1)[0]
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`Timed out waiting for ${type}: ${JSON.stringify(messages)}`)
    },
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return
      const closed = new Promise(resolve => ws.once('close', resolve))
      ws.close()
      await closed
    },
  }
}
