// A newly placed arrow falls onto its target and bounces twice in one second,
// the same curve as the prototype and @keyframes auth-drop in src/style.css
export const DROP_MS = 1000
const ease = {in: t => t * t, out: t => 1 - (1 - t) * (1 - t)}
// [time 0–1, height as a share of the fall, easing into the next key]
const keys = [[0, 1, 'in'], [0.4, 0, 'out'], [0.58, 10 / 70, 'in'], [0.74, 0, 'out'], [0.86, 3 / 70, 'in'], [1, 0]]

// Height above the target, from 1 (start of the fall) to 0 (resting)
export function dropHeight(elapsedMs) {
  const t = elapsedMs / DROP_MS
  if (!(t < 1)) return 0
  if (t <= 0) return 1
  for (let i = 0; i < keys.length - 1; i++) {
    const [t0, h0, curve] = keys[i], [t1, h1] = keys[i + 1]
    if (t <= t1) return h0 + (h1 - h0) * ease[curve]((t - t0) / (t1 - t0))
  }
  return 0
}

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
