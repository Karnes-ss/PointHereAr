// Liquid glass that follows the picture behind it, the way visionOS glass adapts to what is behind it:
// light glass with ink text over a bright picture, smoked glass with white text over a dark one, chosen so text keeps 4.5:1
const linear = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const luminance = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
const ink = luminance(29, 29, 31)
const model = document.createElement('canvas')
const modelContext = model.getContext('2d', {willReadFrequently: true})

export function coverRect(sourceWidth, sourceHeight, width, height) {
  const scale = Math.max(width / sourceWidth, height / sourceHeight)
  return {x: (width - sourceWidth * scale) / 2, y: (height - sourceHeight * scale) / 2, w: sourceWidth * scale, h: sourceHeight * scale}
}

export function containRect(sourceWidth, sourceHeight, width, height) {
  const scale = Math.min(width / sourceWidth, height / sourceHeight)
  return {x: (width - sourceWidth * scale) / 2, y: (height - sourceHeight * scale) / 2, w: sourceWidth * scale, h: sourceHeight * scale}
}

// paint(context, width, height) draws a small copy of what the window shows under the glass (false skips this round);
// panels() lists the glass elements. Each gets data-tone="light" or "dark"; panels with the class "thick" use the thicker tint.
// A non-null frame key identifies unchanged background pixels. Panels can still move independently.
export function watchGlassTone(paint, panels, every = 500, frameKey) {
  setInterval(createGlassToneSampler(paint, panels, frameKey), every)
}

export function createGlassToneSampler(paint, panels, frameKey) {
  let cachedKey, pixels
  return () => {
    if (globalThis.document?.hidden || !globalThis.innerWidth || !globalThis.innerHeight) return
    const width = 96, height = Math.max(1, Math.round(96 * innerHeight / innerWidth))
    const key = frameKey?.()
    if (key == null || key !== cachedKey || model.width !== width || model.height !== height) {
      cachedKey = undefined
      if (model.width !== width || model.height !== height) { model.width = width; model.height = height }
      modelContext.fillStyle = '#111'
      modelContext.fillRect(0, 0, width, height)
      try {
        if (paint(modelContext, width, height) === false) return
        pixels = modelContext.getImageData(0, 0, width, height).data
        cachedKey = key
      } catch { return }
    }
    const kx = width / innerWidth, ky = height / innerHeight
    for (const element of panels()) {
      const rect = element.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      const x0 = Math.max(0, Math.floor(rect.left * kx)), x1 = Math.min(width, Math.ceil(rect.right * kx))
      const y0 = Math.max(0, Math.floor(rect.top * ky)), y1 = Math.min(height, Math.ceil(rect.bottom * ky))
      let r = 0, g = 0, b = 0, n = 0
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4
        r += pixels[i]; g += pixels[i + 1]; b += pixels[i + 2]; n++
      }
      if (!n) continue
      // The light glass: white at 24% (40% when thick) over the picture brightened by 10%
      const tint = element.classList.contains('thick') ? 0.4 : 0.24
      const light = [r, g, b].map(c => tint * 255 + (1 - tint) * Math.min(255, c / n * 1.1))
      const tone = contrast(luminance(...light), ink) >= 4.5 ? 'light' : 'dark'
      if (element.dataset.tone !== tone) element.dataset.tone = tone
    }
  }
}
