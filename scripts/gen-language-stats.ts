/**
 * Generate the README language-composition display from the Git index.
 * Languages come from a fixed extension map with GitHub's linguist colors;
 * documentation, data, assets and build inputs are excluded. The script
 * rewrites one generated region of `README.md` and the SVG legend it embeds,
 * using largest-remainder rounding so displayed percentages sum to exactly
 * 100.0%. Languages below 0.1% or ranked seventh and later are grouped into
 * `Other`. `--check` verifies both artifacts instead of rewriting them.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { generatedRegions, renderGeneratedRegion, spliceGeneratedRegion } from './generated-markdown-regions.ts'

const root = resolve(import.meta.dirname, '..')
const README = 'README.md'
const SVG = 'docs/assets/language-composition.svg'
const SLUG = 'readme-language-stats'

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

/** GitHub linguist color per language, used by the SVG bar and legend. */
export const LANGUAGE_COLORS: Readonly<Record<string, string>> = {
  TypeScript: '#3178c6',
  JavaScript: '#f1e05a',
  CSS: '#563d7c',
  PowerShell: '#012456',
  NSIS: '#222222',
  'C#': '#178600',
  C: '#555555',
  'C++': '#f34b7d',
  Python: '#3572A5',
  HTML: '#e34c26',
  Shell: '#89e051',
  Other: '#8b949e',
}

/** Color of a language without a registered linguist color. */
const FALLBACK_COLOR = '#8b949e'

/** Exact share at or above which a ranked language keeps its own legend entry. */
const MIN_DISPLAY_SHARE = 0.1
/** Number of top-ranked languages shown individually; later ranks join Other. */
const MAX_NAMED_LANGUAGES = 6
/** Legend label of the grouped remainder. */
const OTHER_LANGUAGE = 'Other'

/** Width of the SVG canvas in pixels. */
const SVG_WIDTH = 460
/** Display width of the embedded SVG in the README, relative to the content column. */
const README_IMAGE_WIDTH = '80%'
/** Height of the stacked bar in pixels. */
const BAR_HEIGHT = 8
/** Vertical gap between the bar and the legend in pixels. */
const LEGEND_GAP = 10
/** Line height of one legend row in pixels. */
const LEGEND_LINE = 18
/** Radius of one legend dot in pixels. */
const LEGEND_DOT_RADIUS = 4
/** Horizontal gap between a legend dot and its label in pixels. */
const LEGEND_DOT_GAP = 4
/** Horizontal gap between legend entries in pixels. */
const LEGEND_ENTRY_GAP = 16
/** Font size of the legend in pixels. */
const LEGEND_FONT_SIZE = 12
/** Baseline offset inside one legend row in pixels. */
const LEGEND_BASELINE = 10
/** Estimated advance of one narrow character at the legend font size. */
const NARROW_WIDTH = 6.6
/** Estimated advance of one wide (CJK) character at the legend font size. */
const WIDE_WIDTH = 12
/** Characters treated as full-width when estimating legend width. */
const WIDE_CHARACTER = /[\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe10-\ufe6f\uff00-\uffef]/

/** One counted file's repository-relative path and byte size. */
export interface TrackedFile {
  path: string
  size: number
}

/** One language's byte total and exact percentage share. */
export interface LanguageShare {
  language: string
  bytes: number
  share: number
}

/** One legend entry placed on the SVG canvas. */
interface LegendEntry {
  label: string
  percent: number
  color: string
  x: number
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
 * Group languages below the display floor or ranked after the named slots into Other.
 * @param shares - language shares from {@link languageShares}, largest first.
 * @returns named shares in rank order, followed by Other when it has bytes.
 */
export function groupedLanguageShares(shares: readonly LanguageShare[]): LanguageShare[] {
  const total = shares.reduce((sum, entry) => sum + entry.bytes, 0)
  const named: LanguageShare[] = []
  let otherBytes = 0
  for (const [index, entry] of shares.entries()) {
    if (index < MAX_NAMED_LANGUAGES && entry.share >= MIN_DISPLAY_SHARE) named.push(entry)
    else otherBytes += entry.bytes
  }
  if (total === 0 || otherBytes === 0) return named
  return [...named, { language: OTHER_LANGUAGE, bytes: otherBytes, share: otherBytes / total * 100 }]
}

/**
 * Round percentage shares to tenths so they sum to exactly 100.0.
 * @param shares - named exact shares in percent.
 * @returns each name's rounded share in percent.
 */
export function roundedShares(shares: readonly { key: string; share: number }[]): Map<string, number> {
  const exact = shares.map(entry => ({ key: entry.key, exact: entry.share * 10 }))
  const floors = exact.map(entry => ({ key: entry.key, exact: entry.exact, value: Math.floor(entry.exact) }))
  let remaining = 1000 - floors.reduce((sum, entry) => sum + entry.value, 0)
  const byRemainder = [...floors].sort((left, right) =>
    (right.exact - right.value) - (left.exact - left.value) || left.key.localeCompare(right.key))
  for (const entry of byRemainder) {
    if (remaining <= 0) break
    entry.value += 1
    remaining -= 1
  }
  return new Map(floors.map(entry => [entry.key, entry.value / 10]))
}

/**
 * Render the GitHub-style language bar and legend as a standalone SVG.
 * @param shares - language shares from {@link languageShares}.
 * @returns the SVG document, ending with a newline.
 */
export function renderLanguageSvg(shares: readonly LanguageShare[]): string {
  if (shares.length === 0) throw new Error('language stats: no tracked source files')
  const grouped = groupedLanguageShares(shares)
  const rounded = roundedShares(grouped.map(entry => ({ key: entry.language, share: entry.share })))
  const labels = grouped.map(entry => ({
    label: entry.language,
    percent: rounded.get(entry.language) ?? 0,
    color: LANGUAGE_COLORS[entry.language] ?? FALLBACK_COLOR,
  }))
  const segments: string[] = []
  let offset = 0
  grouped.forEach((entry, index) => {
    const width = index === grouped.length - 1 ? SVG_WIDTH - offset : entry.share / 100 * SVG_WIDTH
    segments.push(`<rect x="${number(offset)}" y="0" width="${number(width)}" height="${BAR_HEIGHT}" fill="${labels[index]?.color ?? FALLBACK_COLOR}"/>`)
    offset += width
  })
  const rows: LegendEntry[][] = []
  let row: LegendEntry[] = []
  let cursor = 0
  for (const entry of labels) {
    const width = LEGEND_DOT_RADIUS * 2 + LEGEND_DOT_GAP + textWidth(`${entry.label} ${entry.percent.toFixed(1)}%`)
    if (row.length > 0 && cursor + width > SVG_WIDTH) {
      rows.push(row)
      row = []
      cursor = 0
    }
    row.push({ ...entry, x: cursor })
    cursor += width + LEGEND_ENTRY_GAP
  }
  if (row.length > 0) rows.push(row)
  const height = BAR_HEIGHT + LEGEND_GAP + rows.length * LEGEND_LINE + 2
  const alt = `语言构成：${labels.map(entry => `${entry.label} ${entry.percent.toFixed(1)}%`).join('、')}`
  const legend = rows.flatMap((entries, rowIndex) => {
    const baseline = BAR_HEIGHT + LEGEND_GAP + rowIndex * LEGEND_LINE + LEGEND_BASELINE
    return entries.flatMap(entry => [
      `<circle cx="${number(entry.x + LEGEND_DOT_RADIUS)}" cy="${number(baseline - LEGEND_DOT_RADIUS)}" r="${LEGEND_DOT_RADIUS}" fill="${entry.color}"/>`,
      `<text x="${number(entry.x + LEGEND_DOT_RADIUS * 2 + LEGEND_DOT_GAP)}" y="${number(baseline)}">${escapeXml(entry.label)} ${entry.percent.toFixed(1)}%</text>`,
    ])
  })
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${number(height)}" viewBox="0 0 ${SVG_WIDTH} ${number(height)}" role="img" aria-label="${escapeXml(alt)}">`,
    `  <style>text{font:${LEGEND_FONT_SIZE}px -apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;fill:#57606a}@media (prefers-color-scheme:dark){text{fill:#9198a1}}</style>`,
    `  <defs><clipPath id="bar"><rect width="${SVG_WIDTH}" height="${BAR_HEIGHT}" rx="${BAR_HEIGHT / 2}"/></clipPath></defs>`,
    '  <g clip-path="url(#bar)">',
    ...segments.map(segment => `    ${segment}`),
    '  </g>',
    ...legend.map(item => `  ${item}`),
    '</svg>',
    '',
  ].join('\n')
}

/**
 * Render the generated README region that embeds the SVG.
 * @param shares - language shares from {@link languageShares}.
 * @returns one HTML image tag with the composition in its alt text.
 */
export function renderLanguageStats(shares: readonly LanguageShare[]): string {
  if (shares.length === 0) throw new Error('language stats: no tracked source files')
  const grouped = groupedLanguageShares(shares)
  const rounded = roundedShares(grouped.map(entry => ({ key: entry.language, share: entry.share })))
  const alt = `语言构成：${grouped.map(entry => `${entry.language} ${(rounded.get(entry.language) ?? 0).toFixed(1)}%`).join('、')}`
  return `<img src="${SVG}" width="${README_IMAGE_WIDTH}" alt="${escapeXml(alt)}">`
}

/**
 * Read staged file paths and sizes from the Git index of the current branch,
 * so the generated values describe the commit being prepared rather than
 * unrelated working-tree edits.
 * @param directory - repository directory; defaults to this script's root.
 * @returns one entry per regular staged file.
 */
export function trackedFiles(directory = root): TrackedFile[] {
  const entries = execFileSync('git', ['ls-files', '-z', '-s'], {
    cwd: directory,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).split('\0').filter(Boolean).flatMap((line) => {
    const tab = line.indexOf('\t')
    if (tab === -1) return []
    const [mode, sha, stage] = line.slice(0, tab).split(' ')
    // Unmerged stages and submodule gitlinks have no single regular file blob.
    if (stage !== '0' || mode === '160000') return []
    return [{ path: line.slice(tab + 1), sha: sha ?? '' }]
  })
  if (entries.length === 0) return []
  const described = execFileSync('git', ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], {
    cwd: directory,
    input: entries.map(entry => entry.sha).join('\n'),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).trim().split('\n')
  if (described.length !== entries.length) throw new Error('language stats: git cat-file returned an unexpected entry count')
  return entries.map((entry, index) => {
    const [sha, type, size] = (described[index] ?? '').split(' ')
    if (sha !== entry.sha || type !== 'blob') throw new Error(`language stats: ${entry.path} is not a readable blob`)
    return { path: entry.path, size: Number(size) }
  })
}

/** The generated README region for the current index. */
export function languageStatsRegion(): string {
  return renderGeneratedRegion(SLUG, renderLanguageStats(languageShares(trackedFiles())))
}

/** The generated SVG for the current index. */
export function languageStatsSvg(): string {
  return renderLanguageSvg(languageShares(trackedFiles()))
}

/**
 * Rewrite the README region and SVG, or verify them with `--check`.
 * @param check - compare instead of writing; throws with the regeneration command on drift.
 */
export function main(check = false): void {
  const readmePath = resolve(root, README)
  const svgPath = resolve(root, SVG)
  const region = languageStatsRegion()
  const svg = languageStatsSvg()
  if (check) {
    const matches = generatedRegions(readFileSync(readmePath, 'utf8')).filter(candidate => candidate.slug === SLUG)
    if (matches.length !== 1) {
      throw new Error(`language stats: expected exactly 1 generated region '${SLUG}' in ${README}, found ${matches.length}`)
    }
    if (matches[0]?.text !== region) {
      throw new Error('language stats: README display is stale; run `pnpm run gen-language-stats` and commit the result')
    }
    if (!existsSync(svgPath) || readFileSync(svgPath, 'utf8') !== svg) {
      throw new Error(`language stats: ${SVG} is missing or stale; run \`pnpm run gen-language-stats\` and commit the result`)
    }
    return
  }
  assertNoUnstagedChanges(README)
  assertNoUnstagedChanges(SVG)
  writeFileSync(readmePath, spliceGeneratedRegion(readFileSync(readmePath, 'utf8'), region))
  mkdirSync(dirname(svgPath), { recursive: true })
  writeFileSync(svgPath, svg)
}

/**
 * Refuse to regenerate a file with unstaged edits: the commit hook stages the
 * whole file, which would otherwise swallow unrelated changes.
 * @param path - repository-relative path to check.
 */
function assertNoUnstagedChanges(path: string): void {
  try {
    execFileSync('git', ['diff', '--quiet', '--', path], { cwd: root })
  } catch {
    throw new Error(`language stats: ${path} has unstaged changes; commit or stash them before regenerating`)
  }
}

/**
 * Estimate the rendered width of a legend label.
 * @param text - label at the legend font size.
 * @returns approximate width in pixels.
 */
function textWidth(text: string): number {
  let width = 0
  for (const character of text) width += WIDE_CHARACTER.test(character) ? WIDE_WIDTH : NARROW_WIDTH
  return width
}

/**
 * Escape text for XML content and attributes.
 * @param value - raw text.
 * @returns the escaped text.
 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Format one SVG coordinate deterministically.
 * @param value - pixel value.
 * @returns the value rounded to hundredths without trailing zeros.
 */
function number(value: number): string {
  return String(Math.round(value * 100) / 100)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main(process.argv.includes('--check'))
}
