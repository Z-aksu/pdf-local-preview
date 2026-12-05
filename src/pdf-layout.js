export function calculateFittedPageWidth(viewportWidth, sidePadding, borderWidth) {
  return Math.min(960, Math.max(1, viewportWidth - 2 * (sidePadding + borderWidth)))
}

export function calculateReadingProgress({ scrollTop, scrollHeight, clientHeight }) {
  const scrollRange = scrollHeight - clientHeight
  if (scrollRange <= 0) return 1
  return Math.max(0, Math.min(1, scrollTop / scrollRange))
}

const MAX_CANVAS_PIXELS = 8_388_608
const MAX_CANVAS_SIDE = 8192

export function calculateCanvasPixelRatio(width, height, devicePixelRatio) {
  return Math.min(
    devicePixelRatio || 1,
    2,
    Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
    MAX_CANVAS_SIDE / Math.max(width, height),
  )
}
