import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'

const [pkg] = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, 'pack', '--dry-run', '--ignore-scripts', '--json',
], { encoding: 'utf8' }))
const packagedFiles = new Set(pkg.files.map(({ path }) => path))

function checkFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) checkFiles(path)
    else assert(packagedFiles.has(path), `${path} is missing from the npm package`)
  }
}

assert(packagedFiles.has('dist/index.html'), 'The installed CLI needs dist/index.html to start')
assert(packagedFiles.has('bin/pdf-open.js'))
checkFiles('dist')
assert(![...packagedFiles].some((path) => /^(e2e|test|test-results|tmp)\//.test(path)))
console.log(`npm package verified (${packagedFiles.size} files).`)
