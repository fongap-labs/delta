/**
 * P7 staged-cleanup readiness gate.
 *
 * Enforces the directive's red line mechanically: nothing may be deleted
 * before its replacement is proven. Every registered candidate must name a
 * legacy path, a replacement path and P7 evidence; a `pending` candidate must
 * still exist, a `ready` candidate must have zero production references, and a
 * `removed` candidate must be gone with its replacement present and its
 * license retained. The frozen P0 inventory must still match, so any
 * unregistered deletion fails here first.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const registry = JSON.parse(readFileSync(join(REPO_ROOT, 'engine', 'cleanup-registry.json'), 'utf8'))
const problems = []

if (registry.schema_version !== 1) problems.push('cleanup registry schema_version must be 1')
if (!Array.isArray(registry.candidates)) problems.push('cleanup registry candidates must be an array')

/** Every module specifier imported by tracked TypeScript sources under one area. */
function referencesTo(token) {
  let count = 0
  const walk = path => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const full = join(path, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!/\.(?:ts|tsx|mts|cts|mjs|json|yml|yaml)$/u.test(entry.name)) continue
      const text = readFileSync(full, 'utf8')
      if (text.includes(token)) count += text.split(token).length - 1
    }
  }
  for (const area of ['packages', 'apps', 'vendor']) {
    const dir = join(REPO_ROOT, area)
    if (existsSync(dir)) walk(dir)
  }
  return count
}

const seen = new Set()
for (const candidate of registry.candidates ?? []) {
  const label = candidate.id ?? '<missing id>'
  if (typeof candidate.id !== 'string' || candidate.id === '') problems.push('every candidate needs a non-empty id')
  if (seen.has(candidate.id)) problems.push(`${label}: duplicate candidate id`)
  seen.add(candidate.id)
  if (typeof candidate.legacy !== 'string' || !existsSync(join(REPO_ROOT, candidate.legacy))) {
    if (candidate.status !== 'removed') problems.push(`${label}: legacy path is missing before removal: ${String(candidate.legacy)}`)
  }
  if (candidate.phase !== 'P7') problems.push(`${label}: cleanup only happens in P7`)
  if (!Array.isArray(candidate.evidence) || candidate.evidence.length === 0) problems.push(`${label}: removal needs recorded evidence`)
  if (candidate.status === 'removed') {
    if (existsSync(join(REPO_ROOT, candidate.legacy))) problems.push(`${label}: removed candidate still exists`)
    if (typeof candidate.replacement !== 'string' || !existsSync(join(REPO_ROOT, candidate.replacement))) problems.push(`${label}: removal without a present replacement`)
    if (typeof candidate.license !== 'string' || !existsSync(join(REPO_ROOT, candidate.license))) problems.push(`${label}: removal must retain its license`)
    continue
  }
  if (candidate.status === 'ready') {
    if (typeof candidate.replacement !== 'string' || !existsSync(join(REPO_ROOT, candidate.replacement))) problems.push(`${label}: ready without a present replacement`)
    const references = referencesTo(candidate.referenceToken ?? candidate.legacy)
    if (references !== 0) problems.push(`${label}: ready with ${references} production reference(s)`)
  }
}

// The frozen P0 inventory is the backstop against unregistered deletions.
const inventory = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'acceptance', 'custom-plugin-inventory.mjs')], { cwd: REPO_ROOT, encoding: 'utf8' })
if (inventory.status !== 0) problems.push(`frozen inventory no longer matches: ${(inventory.stdout ?? inventory.stderr ?? '').slice(-500)}`)

const candidates = registry.candidates ?? []
console.log(`cleanup-readiness: registry=${candidates.length} ready=${candidates.filter(entry => entry.status === 'ready').length} removed=${candidates.filter(entry => entry.status === 'removed').length}`)
if (problems.length > 0) {
  console.error(`cleanup-readiness: failed:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
console.log('cleanup-readiness: no staged cleanup is permitted before a proven replacement; the frozen inventory is intact')
