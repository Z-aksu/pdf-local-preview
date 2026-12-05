import { test as base, expect } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPdfApp } from '../server/app.js'

// Self-contained, deterministic PDF with alternating portrait/landscape geometry
// and a colored marker that proves the worker drew actual content to the canvas.
function makePdf(options) {
  const { pageCount, rotation = 0, mediaBox } = Number.isInteger(options) ? { pageCount: options } : options
  const content = '0.15 0.45 0.75 rg 20 20 260 260 re f\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pageCount} /Kids [${Array.from({ length: pageCount }, (_, i) => `${i + 4} 0 R`).join(' ')}] >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    ...Array.from({ length: pageCount }, (_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${mediaBox || (i % 3 === 1 ? '800 600' : '600 800')}] /Rotate ${rotation} /Resources << >> /Contents 3 0 R >>`),
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = pdf.length
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = pdf.length
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return pdf
}

const staticDir = process.env.PDF_TEST_DIST || fileURLToPath(new URL('../dist/', import.meta.url))

export const test = base.extend({
  workspace: async ({}, use) => {
    const resources = []
    try {
      await use(async ({ files = {}, language = 'en', blurLockScreen = false, lockPassword = '' } = {}) => {
        const dir = await mkdtemp(path.join(os.tmpdir(), 'pdf-reader-ui-'))
        const resource = { dir }
        resources.push(resource)
        const put = async (name, pages) => {
          const file = path.join(dir, name)
          await mkdir(path.dirname(file), { recursive: true })
          await writeFile(file, typeof pages === 'string' ? pages : makePdf(pages))
        }
        await Promise.all(Object.entries(files).map(([name, pages]) => put(name, pages)))
        const app = createPdfApp({ rootDir: dir, staticDir, config: { language, blurLockScreen, lockPassword } })
        const server = app.listen(0, '127.0.0.1')
        resource.server = server
        await once(server, 'listening')
        return { url: `http://127.0.0.1:${server.address().port}`, dir, put }
      })
    } finally {
      for (const { dir, server } of resources) {
        if (server) {
          await new Promise((resolve) => {
            server.close(resolve)
            server.closeAllConnections()
          })
        }
        await rm(dir, { recursive: true, force: true })
      }
    }
  },
  browserErrors: [async ({ page }, use) => {
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await use(errors)
    expect(errors).toEqual([])
  }, { auto: true }],
})

export { expect }
export const fileButton = (page, name) => page.locator('.tree-row--file').getByText(name, { exact: true })
export const activeViewer = (page) => page.locator('.pdf-viewer:visible')
export const visiblePage = (page, number) => activeViewer(page).locator(`[data-page-number="${number}"]`)

export async function expectPainted(page, number = 1) {
  const canvas = visiblePage(page, number).locator('canvas')
  await expect.poll(() => canvas.evaluate((element) => {
    if (!element.style.width || !element.width || !element.height) return []
    return Array.from(element.getContext('2d').getImageData(Math.floor(element.width * 0.2), Math.floor(element.height * 0.8), 1, 1).data)
  })).toEqual([38, 115, 191, 255])
}

export async function goToPage(page, number) {
  const input = activeViewer(page).getByRole('spinbutton')
  await input.fill(String(number))
  await input.press('Enter')
  await expect(visiblePage(page, number)).toHaveClass(/pdf-page--active/)
  await expect.poll(() => visiblePage(page, number).evaluate((element) => {
    return Math.round(element.getBoundingClientRect().top - element.closest('.pdf-viewport').getBoundingClientRect().top)
  })).toBeCloseTo(24, 0)
}

export function readPagePosition(page, number) {
  return visiblePage(page, number).evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return (element.closest('.pdf-viewport').getBoundingClientRect().top - rect.top) / rect.height
  })
}

export async function scrollInsidePage(page, number, ratio) {
  await visiblePage(page, number).evaluate((element, fraction) => {
    const viewport = element.closest('.pdf-viewport')
    const { top, height } = element.getBoundingClientRect()
    viewport.scrollTop += top - viewport.getBoundingClientRect().top + fraction * height
  }, ratio)
}
