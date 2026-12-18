/**
 * Generate the README language-composition table from working-tree source
 * sizes. Languages come from a fixed extension map; documentation, data,
 * assets and build inputs are excluded. Shares use the largest-remainder
 * method so the displayed percentages always sum to exactly 100.00%. `--check`
 * verifies the README region instead of rewriting it.
 */

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync, type Stats } from 'node:fs'
import { resolve } from 'node:path'
import { generatedRegions, renderGeneratedRegion, spliceGeneratedRegion } from './generated-markdown-regions.ts'

const root = resolve(import.meta.dirname, '..')
const README = 'README.md'
const SLUG = 'readme-language-stats'

/** Languages listed individually before the grouped remainder. */
const LISTED_LANGUAGES = 4

/** Language by lowercase extension; unlisted extensions are documentation, data, assets or build inputs and do not count. */
export const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.mts': 'TypeScript',
  '.js': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.css': 'CSS',
  '.ps1': 'PowerShell',
  '.nsh': 'NSIS',
  '.cs': 'C#',
  '.c': 'C',
  '.h': 'C',
  '.cpp': 'C++',
  '.py': 'Python',
  '.html': 'HTML',
  '.sh': 'Shell',
}

/** One counted file's repository-relative path and byte size. */
export interface TrackedFile {
  path: string
  size: number
}

/** One display group's byte total and exact percentage share. */
export interface LanguageShare {
  language: string
  bytes: number
  share: number
}

/**
 * Aggregate file sizes by language, largest first.
 * @param files - counted files with their byte sizes.
 * @returns one entry per language; empty when no file maps to a language.
 */
export function languageShares(files: readonly TrackedFile[]): LanguageShare[] {
  const bytes = new Map<string, number>()
  for (const file of files) {
    if (file.size <= 0) continue
    const dot = file.path.lastIndexOf('.')
    const extension = dot === -1 ? '' : file.path.slice(dot).toLowerCase()
    const language = LANGUAGE_BY_EXTENSION[extension]
    if (language === undefined) continue
    bytes.set(language, (bytes.get(language) ?? 0) + file.size)
  }
  const total = [...bytes.values()].reduce((sum, value) => sum + value, 0)
  if (total === 0) return []
  return [...bytes.entries()]
    .map(([language, value]) => ({ language, bytes: value, share: value / total * 100 }))
    .sort((left, right) => right.bytes - left.bytes || left.language.localeCompare(right.language))
}

/**
 * Round percentage shares to hundredths so they sum to exactly 100.00.
 * @param shares - named exact shares in percent.
 * @returns each name's rounded share in percent.
 */
export function roundedShares(shares: readonly { key: string; share: number }[]): Map<string, number> {
  const exact = shares.map(entry => ({ key: entry.key, exact: entry.share * 100 }))
  const floors = exact.map(entry => ({ key: entry.key, exact: entry.exact, value: Math.floor(entry.exact) }))
  let remaining = 10000 - floors.reduce((sum, entry) => sum + entry.value, 0)
  const byRemainder = [...floors].sort((left, right) =>
    (right.exact - right.value) - (left.exact - left.value) || left.key.localeCompare(right.key))
  for (const entry of byRemainder) {
    if (remaining <= 0) break
    entry.value += 1
    remaining -= 1
  }
  return new Map(floors.map(entry => [entry.key, entry.value / 100]))
}

/**
 * Render the generated table: the largest languages individually, the rest grouped.
 * @param shares - language shares from {@link languageShares}.
 * @returns the Markdown table body.
 */
export function renderLanguageStats(shares: readonly LanguageShare[]): string {
  if (shares.length === 0) throw new Error('language stats: no tracked source files')
  const listed = shares.slice(0, LISTED_LANGUAGES)
  const rest = shares.slice(LISTED_LANGUAGES)
  const groups = [
    ...listed.map(entry => ({ key: entry.language, bytes: entry.bytes })),
    ...rest.length > 0
      ? [{ key: `其他（${rest.map(entry => entry.language).join('、')}）`, bytes: rest.reduce((sum, entry) => sum + entry.bytes, 0) }]
      : [],
  ]
  const total = groups.reduce((sum, group) => sum + group.bytes, 0)
  const rounded = roundedShares(groups.map(group => ({ key: group.key, share: group.bytes / total * 100 })))
  const rows = groups.map(group => `| ${group.key} | ${(rounded.get(group.key) ?? 0).toFixed(2)}% |`)
  return ['| 语言 | 占比 |', '|---|---|', ...rows].join('\n')
}

/**
 * Read tracked and not-yet-tracked (but not ignored) files from the working tree.
 * Working-tree sizes keep the region stable across the commit that adds it:
 * generated values describe the tree about to be committed, not its parent.
 * @returns one entry per regular file.
 */
export function trackedFiles(): TrackedFile[] {
  const output = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return output.split('\0').filter(Boolean).flatMap((path) => {
    let stat: Stats
    try {
      stat = lstatSync(resolve(root, path))
    } catch {
      // A staged deletion has no working-tree file.
      return []
    }
    return stat.isFile() ? [{ path, size: stat.size }] : []
  })
}

/** The generated region for the current working tree. */
export function languageStatsRegion(): string {
  return renderGeneratedRegion(SLUG, renderLanguageStats(languageShares(trackedFiles())))
}

/**
 * Rewrite the README region, or verify it with `--check`.
 * @param check - compare instead of writing; throws with the regeneration command on drift.
 */
export function main(check = false): void {
  const path = resolve(root, README)
  const content = readFileSync(path, 'utf8')
  const region = languageStatsRegion()
  if (!check) {
    writeFileSync(path, spliceGeneratedRegion(content, region))
    return
  }
  const matches = generatedRegions(content).filter(candidate => candidate.slug === SLUG)
  if (matches.length !== 1) {
    throw new Error(`language stats: expected exactly 1 generated region '${SLUG}' in ${README}, found ${matches.length}`)
  }
  if (matches[0]?.text !== region) {
    throw new Error('language stats: README table is stale; run `pnpm run gen-language-stats` and commit the result')
  }
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main(process.argv.includes('--check'))
}
