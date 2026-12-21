// Encode asynchronously where supported and keep the data URL wire format.
export function encodeJpeg(canvas, quality, done) {
  const failed = () => done(null)
  try {
    if (!canvas.toBlob || typeof FileReader === 'undefined') {
      done(canvas.toDataURL('image/jpeg', quality))
      return
    }
    canvas.toBlob(blob => {
      if (!blob) return failed()
      try {
        const reader = new FileReader()
        reader.onerror = reader.onabort = failed
        reader.onload = () => done(reader.result)
        reader.readAsDataURL(blob)
      } catch { failed() }
    }, 'image/jpeg', quality)
  } catch { failed() }
}
