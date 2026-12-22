/**
 * Memory/Research split boundary acceptance (R-A01).
 *
 * Research may use only Memory's public subpath interface; Memory must not
 * depend on Research at all. Imports are read from the real sources.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const MEMORY = 'packages/delta/memory/src'
const RESEARCH = 'packages/delta/research/src'
const ALLOWED_FROM_MEMORY = [/^@delta\/memory$/u, /^@delta\/memory\/guards$/u, /^@delta\/memory\/locale\/[^/]+\.json$/u]

/** Every module specifier imported by the TypeScript sources under one directory. */
function importSpecifiers(dir) {
  const specifiers = new Set()
  const walk = path => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!/\.tsx?$/u.test(entry.name)) continue
      for (const match of readFileSync(full, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/gu)) specifiers.add(match[1])
    }
  }
  walk(join(REPO_ROOT, dir))
  return [...specifiers].sort()
}

const problems = []
for (const specifier of importSpecifiers(MEMORY)) {
  if (/^@delta\/research/u.test(specifier) || specifier.includes('delta/research')) problems.push(`Memory imports Research: ${specifier}`)
}
for (const specifier of importSpecifiers(RESEARCH)) {
  if (!specifier.startsWith('@delta/memory')) continue
  if (!ALLOWED_FROM_MEMORY.some(pattern => pattern.test(specifier))) problems.push(`Research imports a non-public Memory path: ${specifier}`)
}
if (problems.length > 0) {
  console.error(`research-boundary: failed:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
console.log('research-boundary: passed: Memory does not depend on Research; Research uses only public Memory subpaths')
