/**
 * Coverage and integrity checks for `verify-doc-manifest`: glob semantics,
 * unregistered documents, dead rules, exact-path overrides, generator names,
 * and the repository manifest as checked in.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  globToRegExp,
  manifestFiles,
  readDocManifest,
  verifyDocManifest,
  type DocManifest,
  type DocManifestRule,
  type DocManifestViolation,
} from './verify-doc-manifest.ts'

const root = resolve(import.meta.dirname, '..')

function rule(overrides: Partial<DocManifestRule> = {}): DocManifestRule {
  return {
    id: 'docs',
    match: ['docs/**'],
    layer: 'reference',
    audience: 'contributor',
    kind: 'reference',
    status: 'current',
    source: 'manual',
    ...overrides,
  }
}

function manifest(overrides: Partial<DocManifest> = {}): DocManifest {
  return { version: 1, include: ['docs/**/*.md'], rules: [rule()], ...overrides }
}

function messages(violations: readonly DocManifestViolation[]): string[] {
  return violations.map(violation => violation.message)
}

describe('globToRegExp', () => {
  it('spans zero or more segments for ** and stays inside one segment for *', () => {
    const nested = globToRegExp('docs/**/*.md')
    expect(nested.test('docs/README.md')).toBe(true)
    expect(nested.test('docs/subsystems/session.md')).toBe(true)
    expect(nested.test('docs/config-catalog.json')).toBe(false)
    const flat = globToRegExp('docs/*.md')
    expect(flat.test('docs/README.md')).toBe(true)
    expect(flat.test('docs/subsystems/session.md')).toBe(false)
  })
})

describe('verifyDocManifest', () => {
  it('accepts a manifest that covers every file and names real generators', () => {
    const map = manifest({ generated: { 'docs/config-catalog.md': 'gen-config-catalog' } })
    expect(verifyDocManifest(map, ['docs/README.md', 'docs/config-catalog.md'], new Set(['gen-config-catalog']))).toEqual([])
  })

  it('rejects a document no rule matches', () => {
    const violations = verifyDocManifest(
      manifest({ rules: [rule({ match: ['docs/subsystems/**'] })] }),
      ['docs/glossary.md'],
      new Set(),
    )
    expect(messages(violations)).toContain('matches no documentation rule')
  })

  it('rejects a rule that matches nothing', () => {
    expect(messages(verifyDocManifest(manifest(), [], new Set()))).toContain('matches no document')
  })

  it('rejects duplicate rule ids and unknown lifecycle values', () => {
    const violations = verifyDocManifest(
      manifest({ rules: [rule(), rule({ status: 'stale', source: 'borrowed' })] }),
      ['docs/README.md'],
      new Set(),
    )
    expect(messages(violations)).toEqual(expect.arrayContaining([
      'duplicate rule id',
      'unknown status "stale"',
      'unknown source "borrowed"',
    ]))
  })

  it('rejects overrides for missing documents or unknown fields', () => {
    const violations = verifyDocManifest(
      manifest({
        overrides: {
          'docs/missing.md': { status: 'current' },
          'docs/README.md': { owner: 'nobody' } as never,
        },
      }),
      ['docs/README.md'],
      new Set(),
    )
    expect(messages(violations)).toEqual(expect.arrayContaining([
      'override names a document outside the manifest scope',
      'override uses unknown field "owner"',
    ]))
  })

  it('rejects generated entries whose generator is not a package script', () => {
    const violations = verifyDocManifest(
      manifest({ generated: { 'docs/config-catalog.md': 'gen-missing' } }),
      ['docs/config-catalog.md'],
      new Set(),
    )
    expect(messages(violations)).toContain('generator "gen-missing" is not a package.json script')
  })

  it('accepts the repository manifest as checked in', () => {
    const map = readDocManifest(root)
    const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
    const scripts = new Set(Object.keys(packageJson.scripts ?? {}))
    expect(verifyDocManifest(map, manifestFiles(root, map), scripts)).toEqual([])
  })
})
