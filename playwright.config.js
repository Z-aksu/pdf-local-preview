import { defineConfig, devices } from '@playwright/test'

const channel = process.env.PDF_TEST_BROWSER

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  use: { ...(channel && { channel }), trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testIgnore: '**/mobile.spec.js' },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: '**/mobile.spec.js' },
  ],
})
