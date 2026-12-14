// Match a few textured patches near an annotation. Coordinates always refer to
// the full image, so the same function works for the expert preview and phone.
export function sampleFrame(source) {
  const sourceWidth = source.videoWidth || source.naturalWidth || source.width
  const sourceHeight = source.videoHeight || source.naturalHeight || source.height
  if (!sourceWidth || !sourceHeight) return null
  const scale = Math.min(1, 256 / Math.max(sourceWidth, sourceHeight))
  const width = Math.max(1, Math.round(sourceWidth * scale))
  const height = Math.max(1, Math.round(sourceHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const context = canvas.getContext('2d', {willReadFrequently: true})
  context.drawImage(source, 0, 0, width, height)
  const rgba = context.getImageData(0, 0, width, height).data
  const pixels = new Uint8Array(width * height)
  for (let i = 0; i < pixels.length; i++) {
    const j = i * 4
    pixels[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8
  }
  return {width, height, pixels}
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function matchPatch(before, after, centerX, centerY, radius, range, scores, hint) {
  const {width, height} = before
  const cx = Math.round(centerX * width), cy = Math.round(centerY * height)
  if (cx - radius - range < 0 || cy - radius - range < 0 || cx + radius + range >= width || cy + radius + range >= height) return null
  const side = radius * 2 + 1, count = side * side
  const start = (cy - radius) * width + cx - radius
  const a = before.pixels, b = after.pixels
  let sum = 0, square = 0
  for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
    const value = before.pixels[(cy + y) * width + cx + x]
    sum += value; square += value * value
  }
  const variance = (square - sum * sum / count) / count
  if (variance < 90) return null

  function score(dx, dy, limit) {
    const offset = dy * width + dx
    let difference = 0, squared = 0
    for (let row = 0; row < side; row++) {
      const first = start + row * width
      for (let i = first; i < first + side; i++) {
        const delta = a[i] - b[i + offset]
        difference += delta; squared += delta * delta
      }
      // Even the best brightness correction for these rows already costs
      // this much. Adding pixels cannot reduce the minimum *sum* of errors.
      if (squared - difference * difference / ((row + 1) * side) > limit) return Infinity
    }
    return (squared - difference * difference / count) / count
  }

  const margin = Math.max(8, variance * 0.08)
  // A nearby patch gives an upper bound only. Still visit every offset in
  // the original order for ties. Retain possible runners-up plus rounding slack.
  const seed = score(hint?.dx ?? 0, hint?.dy ?? 0, Infinity)
  let limit = (Math.min(seed, variance * 0.7) + margin) * count + 1
  let best = Infinity, bestX = 0, bestY = 0, index = 0
  for (let dy = -range; dy <= range; dy++) for (let dx = -range; dx <= range; dx++) {
    const value = score(dx, dy, limit)
    scores[index++] = value
    if (value < best) {
      best = value; bestX = dx; bestY = dy
      limit = Math.min(limit, (best + margin) * count + 1)
    }
    // The first exact match cannot be beaten, even by another zero.
    if (best === 0 && value < margin && (dx - bestX) ** 2 + (dy - bestY) ** 2 >= 16) return null
  }
  if (best > variance * 0.7) return null
  index = 0
  for (let dy = -range; dy <= range; dy++) for (let dx = -range; dx <= range; dx++) {
    if (scores[index++] - best < margin && (dx - bestX) ** 2 + (dy - bestY) ** 2 >= 16) return null
  }
  return {dx: bestX, dy: bestY, quality: best / variance}
}

export function alignFrames(before, after, target) {
  if (!before || !after || before.width !== after.width || before.height !== after.height) return null
  if (!Number.isFinite(target?.x) || !Number.isFinite(target?.y)) return null
  const radius = Math.max(5, Math.round(Math.min(before.width, before.height) * 0.035))
  const range = Math.min(24, Math.round(Math.min(before.width, before.height) * 0.11))
  const nearby = [[0, 0], [-0.12, 0], [0.12, 0], [0, -0.12], [0, 0.12]]
  const scores = new Float64Array((2 * range + 1) ** 2)
  const matches = []
  for (const [x, y] of nearby) {
    const match = matchPatch(before, after, target.x + x, target.y + y, radius, range, scores, matches[0])
    if (match) matches.push(match)
  }
  if (!matches.length) return null
  const dx = median(matches.map(match => match.dx))
  const dy = median(matches.map(match => match.dy))
  const agreeing = matches.filter(match => Math.hypot(match.dx - dx, match.dy - dy) <= 3)
  if (agreeing.length < 2 && !(matches[0]?.quality < 0.08 && matches.length === 1)) return null
  return {dx: median(agreeing.map(match => match.dx)) / before.width, dy: median(agreeing.map(match => match.dy)) / before.height, matches: agreeing.length}
}

export function shiftPoint(point, alignment) {
  return [point[0] + alignment.dx, point[1] + alignment.dy]
}
