export function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name] })
}

export function clock(t, start = 1000000) {
  let now = start, sequence = 0
  const timers = new Map()
  t.mock.method(Date, 'now', () => now)
  const schedule = (fn, delay, interval) => {
    const id = {id: ++sequence, unref() { return this }}
    timers.set(id, {fn, delay, interval, at: now + delay})
    return id
  }
  replaceGlobal(t, 'setTimeout', (fn, delay = 0) => schedule(fn, delay, false))
  replaceGlobal(t, 'setInterval', (fn, delay) => schedule(fn, delay, true))
  replaceGlobal(t, 'clearTimeout', id => timers.delete(id))
  replaceGlobal(t, 'clearInterval', id => timers.delete(id))
  return {timers, now: () => now, set: value => { now = value },
    advance(ms) {
      const until = now + ms
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        const [id, timer] = next
        now = timer.at
        if (timer.interval) timer.at += timer.delay
        else timers.delete(id)
        timer.fn()
      }
      now = until
    },
  }
}

export function element() {
  const classes = new Set()
  return {textContent: '', disabled: false, classList: {add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x), toggle: (x, enabled) => enabled ? classes.add(x) : classes.delete(x)}}
}

export function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return {promise, resolve, reject}
}
