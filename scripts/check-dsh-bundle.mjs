#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const skipDirs = new Set(['node_modules', '.git', '.work', 'dist', 'build', 'engine/dsh'])
const root = resolve(process.argv[2] ?? process.cwd())
const rootReal = realpathSync(root)
const errors = []
let checked = 0

function safeFile(path, boundary = rootReal) {
  if (isAbsolute(path) || path.split(/[\\/]/).includes('..')) return undefined
  try {
    const real = realpathSync(resolve(root, path))
    if (!real.startsWith(boundary + sep) || !statSync(real).isFile()) return undefined
    return real
  } catch {
    return undefined
  }
}

function check(path, rel) {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    errors.push(`DSH_BUNDLE_MANIFEST_UNREADABLE: ${dirname(rel)} (${error.code ?? 'PARSE_ERROR'})`)
    return
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !manifest.dsh) return
  const dir = dirname(path)
  const dirReal = realpathSync(dir)
  const label = dirname(rel) === '.' ? rel : dirname(rel)
  const fail = code => errors.push(`DSH_BUNDLE_${code}: ${label}`)
  checked += 1
  if (manifest.private === true) fail('PRIVATE')
  const bundle = manifest.dsh.bundle
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    fail('MISSING_OR_INVALID_BUNDLE')
    return
  }
  const patches = typeof bundle.patch === 'string' ? [bundle.patch] : bundle.patch
  if (!Array.isArray(patches) || patches.length === 0 || !patches.every(p => typeof p === 'string' && p.length > 0)) {
    fail('INVALID_PATCH')
    return
  }
  for (const patch of patches) {
    const target = resolve(dir, patch)
    const real = safeFile(relative(root, target), dirReal)
    if (!real) fail('PATCH_NOT_FOUND_OR_ESCAPE')
  }
  const hasEngine = typeof manifest.engines?.dsh === 'string' && manifest.engines.dsh.length > 0
  const hasPeer = Object.keys(manifest.peerDependencies ?? {}).some(name => /^@deepseek-ai\/dsh(?:-|$)/.test(name))
  if (!hasEngine && !hasPeer) fail('MISSING_DSH_COMPATIBILITY')
}

function walk(dir) {
  let listed
  try {
    listed = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    errors.push(`DSH_BUNDLE_READ_ERROR: ${relative(root, dir)} (${error.code ?? 'UNKNOWN'})`)
    return
  }
  for (const entry of listed) {
    const path = join(dir, entry.name)
    const rel = relative(root, path).split(sep).join('/')
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name) && !skipDirs.has(rel)) walk(path)
    } else if (entry.isFile() && entry.name === 'package.json') {
      check(path, rel)
    }
  }
}

walk(root)
if (errors.length) {
  for (const error of errors) console.error(error)
  process.exitCode = 1
} else {
  console.log(`dsh.bundle precheck passed (${checked} packages).`)
}
