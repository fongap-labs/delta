/**
 * Office three-way split boundary acceptance.
 *
 * The office implementation (`office-kit`) must not depend on the integration
 * layer (`tool-office`), Electron, the client, or the boot/plugin internals,
 * and the integration layer must not depend on Electron, the client, or the
 * boot/plugin internals either. Imports are read from the real TypeScript
 * sources, so the check follows the code rather than a package allowlist.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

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

const forbidden = [
  /^electron$/u,
  /^@deepseek-ai\/dsh-client-/u,
  /^@deepseek-ai\/dsh-app-boot/u,
  /^@deepseek-ai\/dsh-plugin-manager/u,
  /^@deepseek-ai\/dsh-desktop/u,
]
const scopes = [
  { dir: 'packages/document/office-kit/src', extra: [/^@deepseek-ai\/dsh-tool-office/u] },
  { dir: 'packages/document/tool-office/src', extra: [] },
]
const violations = []
for (const scope of scopes) {
  const specs = importSpecifiers(scope.dir)
  if (specs.length === 0) violations.push(`${scope.dir}: no imports found; the scan boundary is wrong`)
  for (const specifier of specs) {
    if ([...forbidden, ...scope.extra].some(pattern => pattern.test(specifier))) violations.push(`${scope.dir}: ${specifier}`)
  }
}
if (violations.length > 0) {
  console.error(`office-boundary: failed:\n  ${violations.join('\n  ')}`)
  process.exit(1)
}
console.log('office-boundary: passed: office implementation imports no Electron, client, boot, plugin-manager or integration package')
