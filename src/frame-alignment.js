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

function matchPatch(before, after, centerX, centerY, radius, range) {
  const {width, height} = before
  const cx = Math.round(centerX * width), cy = Math.round(centerY * height)
  if (cx - radius - range < 0 || cy - radius - range < 0 || cx + radius + range >= width || cy + radius + range >= height) return null
  const count = (radius * 2 + 1) ** 2
  let sum = 0, square = 0
  for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
    const value = before.pixels[(cy + y) * width + cx + x]
    sum += value; square += value * value
  }
  const variance = (square - sum * sum / count) / count
  if (variance < 90) return null

  function score(dx, dy) {
    let difference = 0, squared = 0
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
      const delta = before.pixels[(cy + y) * width + cx + x] - after.pixels[(cy + y + dy) * width + cx + x + dx]
      difference += delta; squared += delta * delta
    }
    return (squared - difference * difference / count) / count
  }

  // A one-pixel change can completely alter a small textured patch, so search
  // every offset instead of skipping pixels and missing the correct position.
  let best = {dx: 0, dy: 0, score: Infinity}
  const candidates = []
  for (let dy = -range; dy <= range; dy++) for (let dx = -range; dx <= range; dx++) {
    const value = score(dx, dy)
    candidates.push({dx, dy, score: value})
    if (value < best.score) best = {dx, dy, score: value}
  }
  const second = Math.min(...candidates.filter(candidate => Math.hypot(candidate.dx - best.dx, candidate.dy - best.dy) >= 4).map(candidate => candidate.score))
  if (best.score > variance * 0.7 || second - best.score < Math.max(8, variance * 0.08)) return null
  return {...best, quality: best.score / variance}
}

export function alignFrames(before, after, target) {
  if (!before || !after || before.width !== after.width || before.height !== after.height) return null
  if (!Number.isFinite(target?.x) || !Number.isFinite(target?.y)) return null
  const radius = Math.max(5, Math.round(Math.min(before.width, before.height) * 0.035))
  const range = Math.min(24, Math.round(Math.min(before.width, before.height) * 0.11))
  const nearby = [[0, 0], [-0.12, 0], [0.12, 0], [0, -0.12], [0, 0.12]]
  const matches = nearby.map(([x, y]) => matchPatch(before, after, target.x + x, target.y + y, radius, range)).filter(Boolean)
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
