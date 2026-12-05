function normalizePageMetrics(pages) {
  if (!Array.isArray(pages)) return []
  return pages
    .filter((page) => (
      Number.isInteger(page?.pageNumber)
      && page.pageNumber > 0
      && Number.isFinite(page.top)
      && Number.isFinite(page.height)
      && page.height > 0
    ))
    .sort((left, right) => left.pageNumber - right.pageNumber)
    .map((page) => ({ ...page }))
}

class PageMetricsIndex {
  constructor(pages) {
    this.pages = normalizePageMetrics(pages)
    this.byNumber = new Map(this.pages.map((page) => [page.pageNumber, page]))
  }

  atOrBefore(scrollTop) {
    let left = 0
    let right = this.pages.length
    while (left < right) {
      const middle = (left + right) >>> 1
      if (this.pages[middle].top <= scrollTop) left = middle + 1
      else right = middle
    }
    return Math.max(0, left - 1)
  }

  nearestPageNumber(scrollTop) {
    const index = this.atOrBefore(scrollTop)
    const page = this.pages[index]
    const next = this.pages[index + 1]
    if (!page) return 1
    const bottom = page.top + page.height
    return next && scrollTop - bottom > next.top - scrollTop ? next.pageNumber : page.pageNumber
  }
}

// Page rectangles are ordered vertically by page number. Reuse this index for
// every scroll event until the viewer's actual layout changes.
export function createPageMetricsIndex(pages) {
  return new PageMetricsIndex(pages)
}

function asPageMetricsIndex(pages) {
  return pages instanceof PageMetricsIndex ? pages : createPageMetricsIndex(pages)
}

function normalizeOffsetRatio(value) {
  const offsetRatio = Number(value)
  if (!Number.isFinite(offsetRatio)) return null

  // Retain subpixel precision without saving browser-specific float noise.
  return Math.round(offsetRatio * 1000000) / 1000000
}

export function createScrollAnchor(scrollTop, pages) {
  const normalizedScrollTop = Number(scrollTop)
  const metrics = asPageMetricsIndex(pages)
  if (!Number.isFinite(normalizedScrollTop) || !metrics.pages.length) return null

  const anchorPage = metrics.pages[metrics.atOrBefore(normalizedScrollTop)]
  const offsetRatio = normalizeOffsetRatio(
    (normalizedScrollTop - anchorPage.top) / anchorPage.height,
  )
  if (offsetRatio === null) return null

  return { pageNumber: anchorPage.pageNumber, offsetRatio }
}

export function resolveScrollAnchor(scrollAnchor, pages, fallbackScrollTop = 0) {
  const fallback = Number(fallbackScrollTop)
  const pageNumber = Number(scrollAnchor?.pageNumber)
  const offsetRatio = Number(scrollAnchor?.offsetRatio)
  const page = asPageMetricsIndex(pages).byNumber.get(pageNumber)

  if (!page || !Number.isFinite(offsetRatio)) {
    return Number.isFinite(fallback) && fallback >= 0 ? fallback : 0
  }
  return Math.max(0, page.top + offsetRatio * page.height)
}

export function createReadingPositionTracker() {
  let position = { scrollTop: 0, scrollAnchor: null }
  let committedMetrics = null
  let committedViewport = null

  function get() {
    return {
      scrollTop: position.scrollTop,
      scrollAnchor: position.scrollAnchor ? { ...position.scrollAnchor } : null,
    }
  }

  function sameLayout(metrics, viewport) {
    if (!committedMetrics || viewport?.width !== committedViewport?.width || viewport?.height !== committedViewport?.height) return false
    if (metrics === committedMetrics) return true
    const committedPages = committedMetrics.pages
    return metrics.pages.length === committedPages.length && metrics.pages.every((page, index) => {
      const previous = committedPages[index]
      return page.pageNumber === previous.pageNumber
        && Math.abs(page.top - previous.top) < 0.01
        && Math.abs(page.height - previous.height) < 0.01
    })
  }

  function rememberLayout(metrics, viewport) {
    committedMetrics = metrics
    committedViewport = viewport ? { ...viewport } : null
  }

  function capture(scrollTop, pages, viewport, acceptLayoutChange = false) {
    const nextScrollTop = Number(scrollTop)
    const metrics = asPageMetricsIndex(pages)
    if (!Number.isFinite(nextScrollTop) || !metrics.pages.length) return get()

    // Responsive CSS can change gaps, padding, or clamp scrollTop before the
    // resize observer runs. Those intermediate coordinates are not user input.
    if (!acceptLayoutChange && !sameLayout(metrics, viewport)) return get()
    if (acceptLayoutChange || nextScrollTop !== position.scrollTop || !position.scrollAnchor) {
      position = {
        scrollTop: Math.max(0, nextScrollTop),
        scrollAnchor: createScrollAnchor(nextScrollTop, metrics),
      }
      rememberLayout(metrics, viewport)
    }
    return get()
  }

  function resolve(pages) {
    return resolveScrollAnchor(position.scrollAnchor, pages, position.scrollTop)
  }

  function commit(scrollTop, pages, viewport) {
    const metrics = asPageMetricsIndex(pages)
    position.scrollTop = Math.max(0, Number(scrollTop) || 0)
    // Keep the logical anchor: browsers may round or clamp the applied scroll
    // offset. Recapturing it here compounds that error on every mode switch.
    if (!position.scrollAnchor) {
      position.scrollAnchor = createScrollAnchor(position.scrollTop, metrics)
    }
    rememberLayout(metrics, viewport)
  }

  function reset({ scrollTop = 0, scrollAnchor = null } = {}) {
    position = {
      scrollTop: Math.max(0, Number(scrollTop) || 0),
      scrollAnchor: scrollAnchor ? { ...scrollAnchor } : null,
    }
    committedMetrics = null
    committedViewport = null
  }

  return { get, capture, resolve, commit, reset }
}
