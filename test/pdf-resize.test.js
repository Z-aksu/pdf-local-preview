import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { calculateCanvasPixelRatio, calculateFittedPageWidth } from '../src/pdf-layout.js'

const appSource = await readFile(new URL('../src/App.vue', import.meta.url), 'utf8')
const viewerSource = (await readFile(new URL('../src/components/PdfViewer.vue', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

test('fit width budgets for both page borders and the responsive side padding', () => {
  assert.equal(calculateFittedPageWidth(815, 36, 1), 741)
  assert.equal(calculateFittedPageWidth(760, 18, 1), 722)
  assert.equal(calculateFittedPageWidth(320, 18, 1), 282)
})

test('fit width stays positive in a tight reader and caps large pages', () => {
  assert.equal(calculateFittedPageWidth(200, 36, 1), 126)
  assert.equal(calculateFittedPageWidth(40, 36, 1), 1)
  assert.equal(calculateFittedPageWidth(1200, 36, 1), 960)
})

function sourceBetween(source, start, end) {
  const startIndex = source.indexOf(start)
  const endIndex = source.indexOf(end, startIndex + start.length)
  assert.notEqual(startIndex, -1, `Missing source marker: ${start}`)
  assert.notEqual(endIndex, -1, `Missing source marker: ${end}`)
  return source.slice(startIndex, endIndex)
}

test('pointer dragging suppresses PDF resize rendering until the sidebar is released', () => {
  assert.match(
    appSource,
    /:suppress-resize-render="resizingSidebar"/,
  )

  const resizeObserverSource = sourceBetween(
    viewerSource,
    'resizeObserver = new ResizeObserver',
    'if (props.active && viewportElement.value)',
  )
  assert.match(
    resizeObserverSource,
    /if \(!props\.active \|\| props\.suppressResizeRender\) \{[\s\S]*?return\n    \}/,
  )
})

test('focus mode uses the same position-preserving resize debounce as normal reading', () => {
  const resizeObserverSource = sourceBetween(
    viewerSource,
    'resizeObserver = new ResizeObserver',
    'if (props.active && viewportElement.value)',
  )

  assert.doesNotMatch(resizeObserverSource, /props\.focusMode|fittedPageWidth\.value =|invalidateVisiblePages/)
  assert.match(resizeObserverSource, /scheduleResizeRender\(\)/)
})

test('continuous viewport changes debounce to one position-preserving resize commit', () => {
  const scheduleSource = sourceBetween(
    viewerSource,
    'function scheduleResizeRender()',
    'function changeZoom',
  )

  assert.match(scheduleSource, /if \(resizeRenderTimer\) clearTimeout\(resizeRenderTimer\)/)
  assert.match(scheduleSource, /resizeRenderTimer = window\.setTimeout/)
  assert.match(scheduleSource, /syncViewportWidthPreservingPosition\(\)/)
})

test('resize commits capture the old anchor and restore it after updating page dimensions', () => {
  const syncSource = sourceBetween(
    viewerSource,
    'function syncViewportWidthPreservingPosition()',
    'function scheduleResizeRender',
  )

  const captureIndex = syncSource.indexOf('getReadingPosition()')
  const widthIndex = syncSource.indexOf('fittedPageWidth.value = width')
  assert.ok(captureIndex >= 0, 'resize commit must capture a page-relative anchor')
  assert.ok(widthIndex > captureIndex, 'the anchor must be captured before page dimensions change')
  assert.match(syncSource, /invalidateVisiblePages\(false\)/)
  assert.match(syncSource, /nextTick\(restoreReadingPosition\)/)

  const suppressionWatcherSource = sourceBetween(
    viewerSource,
    'watch(() => props.suppressResizeRender',
    '</script>',
  )
  assert.match(
    suppressionWatcherSource,
    /nextTick\(syncViewportWidthPreservingPosition\)/,
  )
})

test('canvas scaling preserves normal DPR while limiting both total pixels and each side', () => {
  assert.equal(calculateCanvasPixelRatio(800, 1000, 1.5), 1.5)
  assert.equal(calculateCanvasPixelRatio(800, 1000, 3), 2)
  const ratio = calculateCanvasPixelRatio(2400, 4800, 2)
  assert.ok(Math.floor(2400 * ratio) * Math.floor(4800 * ratio) <= 8_388_608)
  assert.ok(calculateCanvasPixelRatio(960, 19_200, 2) * 19_200 <= 8192)
})
