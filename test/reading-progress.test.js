import assert from 'node:assert/strict'
import test from 'node:test'

import { calculateReadingProgress } from '../src/pdf-layout.js'

test('reading progress follows the full vertical scroll range, including fractional offsets', () => {
  const progressAt = (scrollTop) => calculateReadingProgress({ scrollTop, scrollHeight: 3200, clientHeight: 700 })
  assert.equal(progressAt(0), 0)
  assert.equal(progressAt(625.5), 0.2502)
  assert.equal(progressAt(1250), 0.5)
  assert.equal(progressAt(2500), 1)
})

test('reading progress clamps elastic overscroll at either end', () => {
  const progressAt = (scrollTop) => calculateReadingProgress({ scrollTop, scrollHeight: 3200, clientHeight: 700 })
  assert.equal(progressAt(-40), 0)
  assert.equal(progressAt(2540), 1)
})

test('a PDF fully visible without scrolling is already at 100 percent', () => {
  assert.equal(calculateReadingProgress({ scrollTop: 0, scrollHeight: 700, clientHeight: 700 }), 1)
})
