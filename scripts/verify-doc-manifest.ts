/**
 * Verify that `docs/docs.manifest.json` still describes the repository: every
 * in-scope Markdown or JSON document matches a rule, every rule matches at
 * least one document, exact-path overrides name real documents with known
 * fields, and generated entries name existing files whose generator is a
 * `package.json` script. The checker never rewrites the manifest.
 */

import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { uniqueRepoFiles } from './repo-files.ts'

const root = resolve(import.meta.dirname, '..')

/** Repository-relative location of the documentation map. */
export const MANIFEST_PATH = 'docs/docs.manifest.json'

/** Lifecycle values a rule or override may declare. */
const STATUSES = new Set(['current', 'generated', 'record', 'archive'])

/** Source values a rule or override may declare. */
const SOURCES = new Set(['manual', 'generated', 'mixed'])

/** Fields an exact-path override may refine. */
const OVERRIDE_FIELDS = new Set(['layer', 'audience', 'kind', 'status', 'source', 'shipped'])

/** One path rule in the documentation map. */
export interface DocManifestRule {
  /** Stable rule name used in diagnostics. */
  readonly id: string
  /** Repository-relative globs this rule owns. */
  readonly match: readonly string[]
  /** Documentation layer, such as `reference` or `records`. */
  readonly layer: string
  /** Intended reader. */
  readonly audience: string
  /** Documentation type, such as `reference` or `policy`. */
  readonly kind: string
  /** Lifecycle of the matched documents. */
  readonly status: string
  /** Whether the documents are hand-maintained, generated, or mixed. */
  readonly source: string
  /** Whether the documents ship with the product. */
  readonly shipped?: boolean
}

/** Exact-path refinement of the rule that already matched a document. */
export interface DocManifestOverride {
  readonly layer?: string
  readonly audience?: string
  readonly kind?: string
  readonly status?: string
  readonly source?: string
  readonly shipped?: boolean
}

/** Parsed `docs/docs.manifest.json`. */
export interface DocManifest {
  /** Manifest schema version. */
  readonly version: number
  /** Repository-relative globs that bring documents into scope. */
  readonly include: readonly string[]
  /** Repository-relative globs excluded from the include set. */
  readonly exclude?: readonly string[]
  /** Ordered path rules; the first match wins. */
  readonly rules: readonly DocManifestRule[]
  /** Exact-path refinements applied after rule matching. */
  readonly overrides?: Readonly<Record<string, DocManifestOverride>>
  /** Generated documents mapped to the `package.json` script that writes them. */
  readonly generated?: Readonly<Record<string, string>>
}

/** One inconsistency between the manifest and the repository. */
export interface DocManifestViolation {
  /** Document path, or `rule:<id>` for a rule-level failure. */
  readonly subject: string
  /** Human-readable reason the entry is invalid. */
  readonly message: string
}

/**
 * Translate one repository-relative glob into an anchored regular expression.
 * `**` spans zero or more path segments, `*` stays inside one segment, and `?`
 * matches one non-separator character.
 * @param glob - repository-relative glob to compile.
 * @returns an anchored expression over forward-slash paths.
 */
export function globToRegExp(glob: string): RegExp {
  let source = '^'
  for (let index = 0; index < glob.length; index++) {
    const character = glob.charAt(index)
    if (character === '*') {
      if (glob[index + 1] === '*') {
        index++
        if (glob[index + 1] === '/') {
          index++
          source += '(?:[^/]+/)*'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
    } else if (character === '?') {
      source += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(character)) {
      source += `\\${character}`
    } else {
      source += character
    }
  }
  return new RegExp(`${source}$`)
}

function matchesAny(patterns: readonly RegExp[], file: string): boolean {
  return patterns.some(pattern => pattern.test(file))
}

/**
 * Read the documentation map from a repository root.
 * @param scanRoot - absolute repository root.
 * @returns the parsed manifest.
 */
export function readDocManifest(scanRoot: string = root): DocManifest {
  return JSON.parse(readFileSync(resolve(scanRoot, MANIFEST_PATH), 'utf8')) as DocManifest
}

/**
 * Enumerate the documents the manifest brings into scope.
 * @param scanRoot - absolute repository root.
 * @param manifest - parsed manifest; read from scanRoot when omitted.
 * @returns sorted repository-relative forward-slash paths.
 */
export function manifestFiles(scanRoot: string = root, manifest: DocManifest = readDocManifest(scanRoot)): string[] {
  const excluded = (manifest.exclude ?? []).map(globToRegExp)
  return uniqueRepoFiles(scanRoot, manifest.include, path => matchesAny(excluded, path))
    .map(file => relative(scanRoot, file.abs).split(sep).join('/'))
    .sort()
}

/**
 * Check a manifest against an explicit document list and script catalog.
 * @param manifest - parsed documentation map.
 * @param files - in-scope repository-relative document paths.
 * @param scriptNames - names available in `package.json` scripts.
 * @returns every inconsistency, in document order followed by rule order.
 */
export function verifyDocManifest(
  manifest: DocManifest,
  files: readonly string[],
  scriptNames: ReadonlySet<string>,
): DocManifestViolation[] {
  const violations: DocManifestViolation[] = []
  if (manifest.version !== 1) {
    violations.push({ subject: MANIFEST_PATH, message: `unsupported version ${String(manifest.version)}; expected 1` })
  }
  if (manifest.include.length === 0) {
    violations.push({ subject: MANIFEST_PATH, message: 'include must name at least one pattern' })
  }

  const ruleIds = new Set<string>()
  const compiled = manifest.rules.map(rule => ({ rule, patterns: rule.match.map(globToRegExp) }))
  for (const { rule } of compiled) {
    if (ruleIds.has(rule.id)) {
      violations.push({ subject: `rule:${rule.id}`, message: 'duplicate rule id' })
    }
    ruleIds.add(rule.id)
    if (rule.match.length === 0) {
      violations.push({ subject: `rule:${rule.id}`, message: 'has no match patterns' })
    }
    if (!STATUSES.has(rule.status)) {
      violations.push({ subject: `rule:${rule.id}`, message: `unknown status ${JSON.stringify(rule.status)}` })
    }
    if (!SOURCES.has(rule.source)) {
      violations.push({ subject: `rule:${rule.id}`, message: `unknown source ${JSON.stringify(rule.source)}` })
    }
  }

  const matched = new Map<string, number>()
  for (const file of files) {
    const hit = compiled.find(({ patterns }) => matchesAny(patterns, file))
    if (hit === undefined) {
      violations.push({ subject: file, message: 'matches no documentation rule' })
      continue
    }
    matched.set(hit.rule.id, (matched.get(hit.rule.id) ?? 0) + 1)
  }
  for (const { rule } of compiled) {
    if (!matched.has(rule.id)) {
      violations.push({ subject: `rule:${rule.id}`, message: 'matches no document' })
    }
  }

  const fileSet = new Set(files)
  for (const [file, override] of Object.entries(manifest.overrides ?? {})) {
    if (!fileSet.has(file)) {
      violations.push({ subject: file, message: 'override names a document outside the manifest scope' })
    }
    for (const [field, value] of Object.entries(override)) {
      if (!OVERRIDE_FIELDS.has(field)) {
        violations.push({ subject: file, message: `override uses unknown field ${JSON.stringify(field)}` })
      }
      if (field === 'status' && !STATUSES.has(String(value))) {
        violations.push({ subject: file, message: `override uses unknown status ${JSON.stringify(value)}` })
      }
      if (field === 'source' && !SOURCES.has(String(value))) {
        violations.push({ subject: file, message: `override uses unknown source ${JSON.stringify(value)}` })
      }
    }
  }

  for (const [file, generator] of Object.entries(manifest.generated ?? {})) {
    if (!fileSet.has(file)) {
      violations.push({ subject: file, message: 'generated entry names a document outside the manifest scope' })
    }
    if (!scriptNames.has(generator)) {
      violations.push({ subject: file, message: `generator ${JSON.stringify(generator)} is not a package.json script` })
    }
  }

  return violations
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) {
  const manifest = readDocManifest(root)
  const files = manifestFiles(root, manifest)
  const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const violations = verifyDocManifest(manifest, files, new Set(Object.keys(packageJson.scripts ?? {})))
  if (violations.length > 0) {
    console.error('verify-doc-manifest: documentation map is inconsistent:')
    for (const violation of violations) console.error(`  ${violation.subject}: ${violation.message}`)
    process.exit(1)
  }
  console.log(
    `verify-doc-manifest: ${files.length} file(s) registered across ${manifest.rules.length} rule(s), `
    + `${Object.keys(manifest.generated ?? {}).length} generated path(s) and ${Object.keys(manifest.overrides ?? {}).length} override(s) verified.`,
  )
}
