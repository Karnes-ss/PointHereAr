const MAX_REFERENCE_DISTANCE = 1.2
const MAX_REFERENCE_POINTS = 12
const MIN_MATCHED_POINTS = 3
const MAX_POINT_DISAGREEMENT = 0.12
const MAX_CORRECTION = 0.6

function finitePosition(position) {
  return position && Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z)
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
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
    if (distance <= MAX_REFERENCE_DISTANCE) nearby.push({id, point, distance})
  }
  nearby.sort((a, b) => a.distance - b.distance)
  const references = nearby.slice(0, MAX_REFERENCE_POINTS).map(({id, point}) => ({id, x: point.x, y: point.y, z: point.z}))
  return references.length >= MIN_MATCHED_POINTS ? {references} : null
}

export function estimateAnchorOffset(anchor, pointMap) {
  if (!anchor || !(pointMap instanceof Map)) return null
  const deltas = []
  for (const reference of anchor.references) {
    const current = pointMap.get(reference.id)
    if (!current) continue
    deltas.push({x: current.x - reference.x, y: current.y - reference.y, z: current.z - reference.z})
  }
  if (deltas.length < MIN_MATCHED_POINTS) return null
  const center = {
    x: median(deltas.map(delta => delta.x)),
    y: median(deltas.map(delta => delta.y)),
    z: median(deltas.map(delta => delta.z)),
  }
  const inliers = deltas.filter(delta => Math.hypot(delta.x - center.x, delta.y - center.y, delta.z - center.z) <= MAX_POINT_DISAGREEMENT)
  if (inliers.length < MIN_MATCHED_POINTS) return null
  const offset = {
    x: median(inliers.map(delta => delta.x)),
    y: median(inliers.map(delta => delta.y)),
    z: median(inliers.map(delta => delta.z)),
  }
  if (Math.hypot(offset.x, offset.y, offset.z) > MAX_CORRECTION) return null
  return {...offset, matches: inliers.length}
}
