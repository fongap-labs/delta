/**
 * Product Neutrality Gate: Verify no product-specific coupling in runtime packages.
 * Ensures Runtime, Core, and Capability packages do not depend on Product layer packages.
 */
import { globSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'

const root = resolve(import.meta.dirname, '..')

// Product layer packages that must not be imported by runtime packages
const PRODUCT_PACKAGES = new Set([
  'apps/cli', 'apps/web', 'apps/desktop', 'apps/desktop-host',
])

// Runtime packages (must not depend on product packages)
const RUNTIME_PREFIXES = [
  'packages/core/', 'packages/llm/', 'packages/session/',
  'packages/goal/', 'packages/agent/', 'packages/kernel/',
  'packages/workflow/', 'packages/subagent/', 'packages/goal/',
]

function isRuntimePackage(path: string): boolean {
  return RUNTIME_PREFIXES.some(prefix => path.startsWith(prefix))
}

function isProductPackage(name: string): boolean {
  return PRODUCT_PACKAGES.has(name)
}

function main() {
  const violations: string[] = []

  // Check all package.json files in runtime packages
  for (const rel of globSync('packages/*/*/package.json', { cwd: root }).map(p => p.split(sep).join('/')).sort()) {
    if (!isRuntimePackage(rel)) continue

    const json = JSON.parse(readFileSync(resolve(root, rel), 'utf8')) as {
      name: string
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
    }

    const deps = { ...json.dependencies, ...json.peerDependencies }
    for (const depName of Object.keys(deps)) {
      if (isProductPackage(depName)) {
        violations.push(rel + ': depends on product package ' + depName)
      }
    }
  }

  if (violations.length > 0) {
    console.error('product-neutrality-gate: runtime packages depend on product packages:')
    for (const v of violations) console.error('  ' + v)
    process.exit(1)
  }

  console.log('product-neutrality-gate: no product coupling in runtime packages.')
}

main()
