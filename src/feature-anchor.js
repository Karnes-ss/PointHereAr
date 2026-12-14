const MAX_REFERENCE_DISTANCE = 1.2
const MAX_REFERENCE_POINTS = 12
const MIN_MATCHED_POINTS = 3
const MAX_POINT_DISAGREEMENT = 0.12
const MAX_CORRECTION = 0.6

function finitePosition(position) {
  return position && Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z)
}

// At most 12 values per coordinate. Sort a scratch copy so the three
// coordinates of each original sample stay together for outlier rejection.
function median(values, count, sorted) {
  for (let i = 0; i < count; i++) {
    const value = values[i]
    let j = i
    while (j && sorted[j - 1] > value) {
      sorted[j] = sorted[j - 1]
      j--
    }
    sorted[j] = value
  }
  const middle = Math.floor(count / 2)
  return count % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export function indexWorldPoints(points) {
  const indexed = new Map()
  if (!Array.isArray(points)) return indexed
  for (const point of points) {
    if (point?.id == null || !finitePosition(point.position)) continue
    indexed.set(String(point.id), point.position)
  }
  return indexed
}

export function createFeatureAnchor(position, pointMap) {
  if (!finitePosition(position) || !(pointMap instanceof Map)) return null
  const nearby = []
  for (const [id, point] of pointMap) {
    const distance = Math.hypot(point.x - position.x, point.y - position.y, point.z - position.z)
    if (!(distance <= MAX_REFERENCE_DISTANCE)) continue
    // Keep the first 12 in stable distance order, including ties at the cutoff.
    let i = nearby.length
    if (i === MAX_REFERENCE_POINTS && distance >= nearby[i - 1].distance) continue
    if (i === MAX_REFERENCE_POINTS) i--
    while (i && nearby[i - 1].distance > distance) {
      nearby[i] = nearby[i - 1]
      i--
    }
    nearby[i] = {id, point, distance}
  }
  const references = nearby.map(({id, point}) => ({id, x: point.x, y: point.y, z: point.z}))
  return references.length >= MIN_MATCHED_POINTS ? {references} : null
}

export function estimateAnchorOffset(anchor, pointMap, scratch = {xs: [], ys: [], zs: [], sorted: []}) {
  if (!anchor || !(pointMap instanceof Map)) return null
  const {xs, ys, zs, sorted} = scratch
  let count = 0
  for (const reference of anchor.references) {
    const current = pointMap.get(reference.id)
    if (!current) continue
    xs[count] = current.x - reference.x
    ys[count] = current.y - reference.y
    zs[count] = current.z - reference.z
    count++
  }
  if (count < MIN_MATCHED_POINTS) return null
  let x = median(xs, count, sorted), y = median(ys, count, sorted), z = median(zs, count, sorted)
  let matches = 0
  for (let i = 0; i < count; i++) {
    if (Math.hypot(xs[i] - x, ys[i] - y, zs[i] - z) <= MAX_POINT_DISAGREEMENT) {
      xs[matches] = xs[i]; ys[matches] = ys[i]; zs[matches] = zs[i]
      matches++
    }
  }
  if (matches < MIN_MATCHED_POINTS) return null
  if (matches !== count) {
    x = median(xs, matches, sorted); y = median(ys, matches, sorted); z = median(zs, matches, sorted)
  }
  if (Math.hypot(x, y, z) > MAX_CORRECTION) return null
  return {x, y, z, matches}
}
