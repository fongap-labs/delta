/**
 * Package boundary gate: production sources may not reach into another
 * workspace package by relative path or through a `.../src/...` subpath.
 * Tests and fixtures stay out of scope because they deliberately exercise
 * internal seams; package manifests, not file paths, define production edges.
 */
import { globSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from './semantic-compiler-api.ts'

const root = resolve(import.meta.dirname, '..')

/** Production source files scanned by the gate. */
const SOURCE_GLOBS = ['packages/*/*/src/**/*.{ts,tsx,mts}', 'packages/*/*/src/**/*.cts']

/** Test and fixture paths are outside the production boundary contract. */
const TEST_PATH = /(?:^|\/)(?:tests?|fixtures?)\/|\.(?:spec|e2e|test)\.[cm]?[jt]sx?$/u

/**
 * The test-support tier is development infrastructure, not product runtime:
 * it intentionally reaches into client internals to assemble test contexts.
 */
const TEST_SUPPORT_PREFIX = 'packages/test-support/'

/** One production import that crosses a package boundary outside its public contract. */
export interface BoundaryViolation {
  /** Repository-relative source file. */
  file: string
  /** One-based source line of the specifier. */
  line: number
  /** The offending module specifier. */
  specifier: string
}

/**
 * Find production imports that bypass a package's public entry points.
 * A relative specifier is a violation when it resolves outside the owning
 * package directory; a package specifier is a violation when it names a
 * `/src/` subpath instead of a declared export.
 * @param repoRoot - repository root containing the workspace.
 * @param globs - source globs, overridable by fixtures.
 * @returns violations sorted by file and line.
 */
export function findBoundaryViolations(repoRoot: string, globs: readonly string[] = SOURCE_GLOBS): BoundaryViolation[] {
  const violations: BoundaryViolation[] = []
  const files = globs
    .flatMap(glob => globSync(glob, { cwd: repoRoot }))
    .map(file => file.split(sep).join('/'))
    .filter(file => !TEST_PATH.test(file) && !file.startsWith(TEST_SUPPORT_PREFIX))
    .sort()
  for (const file of files) {
    const ownerDir = /^packages\/[^/]+\/[^/]+\//u.exec(file)?.[0]
    if (ownerDir === undefined) continue
    const source = readFileSync(resolve(repoRoot, file), 'utf8')
    for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
      const specifier = imported.fileName
      const line = source.slice(0, imported.pos).split('\n').length
      if (specifier.startsWith('.')) {
        const target = relative(resolve(repoRoot, ownerDir), resolve(repoRoot, dirname(file), specifier))
        if (target.startsWith('..') || isAbsolute(target)) violations.push({ file, line, specifier })
      } else if (/^@[^/]+\/[^/]+\/src(?:\/|$)/u.test(specifier)) {
        violations.push({ file, line, specifier })
      }
    }
  }
  return violations
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const violations = findBoundaryViolations(root)
  if (violations.length > 0) {
    console.error('verify-package-boundaries: production imports must use public package entry points:')
    for (const { file, line, specifier } of violations) console.error(`  ${file}:${String(line)} ${specifier}`)
    process.exitCode = 1
  } else {
    console.log('verify-package-boundaries: no cross-package private imports in production sources.')
  }
}
