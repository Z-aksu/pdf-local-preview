import { activeViewer, expect, expectPainted, fileButton, scrollInsidePage, test, visiblePage } from './fixtures.js'

test('the empty reader does not download the PDF engine', async ({ page, workspace }, testInfo) => {
  const { url } = await workspace({ files: { 'PDF.pdf': 1 } })
  await page.goto(url)
  await expect(fileButton(page, 'PDF.pdf')).toBeVisible()
  const scriptBytes = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter((entry) => /\.m?js$/.test(new URL(entry.name).pathname))
    .reduce((bytes, entry) => bytes + entry.decodedBodySize, 0))
  await testInfo.attach('empty-reader-script-bytes', { body: String(scriptBytes), contentType: 'text/plain' })
  expect(scriptBytes).toBeGreaterThan(0)
  expect(scriptBytes).toBeLessThan(200_000)
  await fileButton(page, 'PDF.pdf').click()
  await expectPainted(page)
})

test('reload restores tabs but fetches only the active PDF until requested', async ({ page, workspace }, testInfo) => {
  const { url } = await workspace({ files: { 'A.pdf': 4, 'B.pdf': 4, 'C.pdf': 4 } })
  await page.goto(url)
  for (const file of ['A.pdf', 'B.pdf', 'C.pdf']) {
    await fileButton(page, file).click()
    await expectPainted(page)
  }
  const requested = new Set()
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/pdf') requested.add(url.searchParams.get('path'))
  })
  await page.reload()
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expect(page.getByRole('tab', { name: 'C.pdf' })).toHaveAttribute('aria-selected', 'true')
  await expectPainted(page)
  await testInfo.attach('pdf-requests-after-reload', { body: JSON.stringify([...requested]), contentType: 'application/json' })
  expect([...requested]).toEqual(['C.pdf'])
  await page.getByRole('tab', { name: 'B.pdf' }).click()
  await expectPainted(page)
  expect([...requested]).toEqual(['C.pdf', 'B.pdf'])
})

test('1,000-page PDF keeps scroll work and live canvases bounded', async ({ page, workspace }, testInfo) => {
  const { url } = await workspace({ files: { 'Long.pdf': 1000 } })
  await page.addInitScript(() => {
    window.measuredPageRects = 0
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      if (this.classList.contains('pdf-page')) window.measuredPageRects++
      return original.call(this)
    }
  })
  await page.goto(url)
  const opening = Date.now()
  await fileButton(page, 'Long.pdf').click()
  await expectPainted(page)
  await scrollInsidePage(page, 850, 0.03)
  await expectPainted(page, 850)
  const measurements = await page.locator('.pdf-viewport:visible').evaluate(async (viewport) => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    await nextFrame()
    await nextFrame()
    window.measuredPageRects = 0
    const start = performance.now()
    for (let i = 0; i < 18; i++) {
      viewport.scrollTop += 45
      await nextFrame()
    }
    await nextFrame()
    const liveCanvases = [...viewport.querySelectorAll('canvas')].filter((canvas) => canvas.style.width && canvas.width && canvas.height)
    return { pageRectReads: window.measuredPageRects, milliseconds: Math.round(performance.now() - start), liveCanvases: liveCanvases.length }
  })
  await testInfo.attach('large-pdf-scroll', { body: JSON.stringify({ ...measurements, openAndJumpMs: Date.now() - opening }), contentType: 'application/json' })
  expect(measurements.pageRectReads).toBeLessThan(180)
  expect(measurements.liveCanvases).toBeLessThan(12)
})

test('PDFs with intrinsic rotation are painted within the page frame', async ({ page, workspace }) => {
  const { url } = await workspace({ files: { 'Rotated.pdf': { pageCount: 1, rotation: 90 } } })
  await page.goto(url)
  await fileButton(page, 'Rotated.pdf').click()
  const frame = visiblePage(page, 1)
  const ratio = () => frame.locator('canvas').evaluate((canvas) => canvas.width / canvas.height)
  await expect.poll(ratio).toBeCloseTo(4 / 3, 2)
  await activeViewer(page).getByTitle('Rotate clockwise').click()
  await expect.poll(ratio).toBeCloseTo(3 / 4, 2)
})

test.describe('high-DPR rendering', () => {
  test.use({ deviceScaleFactor: 2 })

  test('a tall PDF page renders at high DPR without exceeding the canvas pixel budget', async ({ page, workspace }, testInfo) => {
    const { url } = await workspace({ files: { 'Tall.pdf': { pageCount: 1, mediaBox: '600 12000' } } })
    await page.goto(url)
    await fileButton(page, 'Tall.pdf').click()
    const canvas = visiblePage(page, 1).locator('canvas')
    await expect.poll(() => canvas.evaluate((item) => {
      const box = item.parentElement.getBoundingClientRect()
      return item.style.width && Math.abs(parseFloat(item.style.height) - (box.height - 2)) < 0.1
    })).toBe(true)
    const size = await canvas.evaluate((item) => ({ width: item.width, height: item.height, pixels: item.width * item.height }))
    await testInfo.attach('tall-page-canvas', { body: JSON.stringify(size), contentType: 'application/json' })
    expect(size.pixels).toBeGreaterThan(0)
    expect(size.pixels).toBeLessThanOrEqual(8_388_608)
    const marker = await canvas.evaluate((item) => Array.from(item.getContext('2d').getImageData(
      Math.floor(item.width * 0.2), Math.floor(item.height * 0.99), 1, 1,
    ).data))
    expect(marker).toEqual([38, 115, 191, 255])
  })
})
