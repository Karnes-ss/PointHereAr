import * as THREE from 'three'

// A stroke needs one stable depth. Per-point feature hits can lie at unrelated depths.
export function projectStrokeOnPlane(points, hitPositions, camera) {
  if (!Array.isArray(points) || !Array.isArray(hitPositions) || !camera || hitPositions.length < 2) return null
  const hits = hitPositions.filter(point => point && [point.x, point.y, point.z].every(Number.isFinite))
  if (hits.length < 2) return null

  camera.updateMatrixWorld(true)
  const cameraPosition = camera.getWorldPosition(new THREE.Vector3())
  const forward = camera.getWorldDirection(new THREE.Vector3())
  const depths = hits.map(point => new THREE.Vector3(point.x, point.y, point.z).sub(cameraPosition).dot(forward))
    .filter(depth => depth > 0.05 && depth < 10)
    .sort((a, b) => a - b)
  if (depths.length < 2) return null
  const middle = Math.floor(depths.length / 2)
  const depth = depths.length % 2 ? depths[middle] : (depths[middle - 1] + depths[middle]) / 2
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(forward, cameraPosition.clone().addScaledVector(forward, depth))
  const raycaster = new THREE.Raycaster()
  const projected = []
  for (const [x, y] of points) {
    raycaster.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), camera)
    const point = raycaster.ray.intersectPlane(plane, new THREE.Vector3())
    if (!point) return null
    projected.push(point)
  }
  return {points: projected, hitCount: hits.length}
}
