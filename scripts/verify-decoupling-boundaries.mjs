#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const SCAN_ROOTS = ['packages/delta-core/src', 'apps/desktop/resources/app']
const OPTIONAL_ROOTS = ['packages/delta-ui-host/src', 'apps/web/src', 'packages/delta-runtime/src', 'packages/delta-adapter-dsh/src']
const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.css'])
const SKIP_DIRECTORIES = new Set(['node_modules', '.work', 'dist', 'ui-dist'])
const FORBIDDEN = ['@deepseek-ai/', '__DSH_BOOT__', '__DSH_TRANSPORT__', 'dshDesktop', 'DeepSeek Harness', 'DELTA_PRODUCT_UI', 'deltaProduct', 'ui-dist']

function optionValue(name) {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a directory`)
  return value
}

function collectFiles(directory, root, files) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIP_DIRECTORIES.has(entry.name)) continue
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      collectFiles(fullPath, root, files)
      continue
    }
    if (!entry.isFile()) continue
    const dot = entry.name.lastIndexOf('.')
    if (dot < 0 || !EXTENSIONS.has(entry.name.slice(dot))) continue
    files.push(relative(root, fullPath).split('\\').join('/'))
  }
}

const root = resolve(optionValue('--root') ?? process.cwd())
const scannedFiles = []
const problems = []
for (const entry of ['packages/delta-ui/src', 'apps/desktop/src', 'apps/desktop/resources/app/ui-dist']) {
  const path = join(root, entry)
  if (existsSync(path) && readdirSync(path, { recursive: true }).some(file => /\.(?:tsx?|jsx?|html|css|[cm][jt]s)$/i.test(file))) {
    problems.push(`Unexpected second UI: ${entry}`)
  }
}
for (const scanRoot of SCAN_ROOTS) {
  const directory = join(root, ...scanRoot.split('/'))
  if (!existsSync(directory) || !readdirSync(directory, { withFileTypes: true }).length) {
    problems.push(`Scan directory is missing or empty: ${scanRoot}`)
    continue
  }
  collectFiles(directory, root, scannedFiles)
}

for (const entry of OPTIONAL_ROOTS) {
  const directory = join(root, entry)
  if (existsSync(directory)) collectFiles(directory, root, scannedFiles)
}
for (const file of scannedFiles.sort()) {
  const content = readFileSync(join(root, ...file.split('/')), 'utf8')
  const baseScan = SCAN_ROOTS.some(entry => file.startsWith(`${entry}/`)) || file.startsWith('packages/delta-ui-host/src/')
  for (const token of baseScan ? FORBIDDEN : []) {
    if (content.includes(token)) problems.push(`${file}: forbidden token ${token}`)
  }
  const kernel = file.startsWith('packages/delta-runtime/src/') || file.startsWith('packages/delta-adapter-dsh/src/')
  const ui = file.startsWith('packages/delta-ui-host/src/') || file.startsWith('apps/web/src/')
  const forbiddenDependencies = kernel ? ['delta-ui-host', 'apps/web', 'apps/desktop', "from 'electron'", 'from "electron"']
    : ui ? ['delta-adapter-dsh', 'delta-runtime/src', 'engine/lock.json', 'engine/dsh', 'apps/desktop'] : []
  for (const token of forbiddenDependencies) if (content.includes(token)) problems.push(`${file}: forbidden dependency ${token}`)
}

const result = {
  schema_version: 1,
  status: problems.length === 0 ? 'PASS' : 'FAIL',
  scanned_files: scannedFiles.length,
  problems,
}
console.log(JSON.stringify(result, null, 2))
process.exit(problems.length === 0 ? 0 : 1)
