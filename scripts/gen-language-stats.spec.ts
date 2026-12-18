/** Language aggregation, rounding, SVG layout and index sizing stay deterministic. */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LANGUAGE_BY_EXTENSION,
  LANGUAGE_COLORS,
  languageShares,
  renderLanguageStats,
  renderLanguageSvg,
  roundedShares,
  trackedFiles,
  type TrackedFile,
} from './gen-language-stats.ts'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function files(...entries: Array<[string, number]>): TrackedFile[] {
  return entries.map(([path, size]) => ({ path, size }))
}

describe('languageShares', () => {
  it('aggregates known extensions and ignores documentation, data, assets and empty files', () => {
    const shares = languageShares(files(
      ['a.ts', 600],
      ['b.tsx', 200],
      ['c.mts', 100],
      ['d.css', 50],
      ['e.md', 10000],
      ['f.json', 500],
      ['g.png', 4000],
      ['h.ts', 0],
    ))

    expect(shares.map(entry => [entry.language, entry.bytes])).toEqual([['TypeScript', 900], ['CSS', 50]])
    expect(shares[0]?.share).toBeCloseTo(900 / 950 * 100)
  })

  it('is empty when nothing maps to a language', () => {
    expect(languageShares(files(['a.md', 10], ['b.json', 20]))).toEqual([])
  })

  it('assigns a linguist color to every mapped language', () => {
    for (const language of new Set(Object.values(LANGUAGE_BY_EXTENSION))) {
      expect(LANGUAGE_COLORS[language]).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

describe('roundedShares', () => {
  it('sums to exactly 100.00 after rounding', () => {
    const rounded = roundedShares([
      { key: 'A', share: 33.333 },
      { key: 'B', share: 33.333 },
      { key: 'C', share: 33.334 },
    ])

    expect(Math.round([...rounded.values()].reduce((sum, value) => sum + value * 100, 0))).toBe(10000)
    expect([...rounded.values()].every(value => Number.isInteger(Math.round(value * 100)))).toBe(true)
  })
})

describe('renderLanguageSvg', () => {
  const shares = languageShares(files(['a.ts', 750], ['b.css', 250]))

  it('draws a proportional bar whose segments span the canvas', () => {
    const svg = renderLanguageSvg(shares)

    expect(svg).toContain('width="345" height="8" fill="#3178c6"')
    expect(svg).toContain('x="345" y="0" width="115" height="8" fill="#563d7c"')
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg.endsWith('</svg>\n')).toBe(true)
  })

  it('renders the legend and accessible label from rounded percentages', () => {
    const svg = renderLanguageSvg(shares)

    expect(svg).toContain('TypeScript 75.00%')
    expect(svg).toContain('CSS 25.00%')
    expect(svg).toContain('aria-label="语言构成：TypeScript 75.00%、CSS 25.00%"')
  })

  it('rejects an empty composition', () => {
    expect(() => renderLanguageSvg([])).toThrow(/no tracked source files/)
  })
})

describe('renderLanguageStats', () => {
  it('embeds the generated SVG with the composition in its alt text', () => {
    const region = renderLanguageStats(languageShares(files(['a.ts', 750], ['b.css', 250])))

    expect(region).toContain('<img src="docs/assets/language-composition.svg" width="460"')
    expect(region).toContain('alt="语言构成：TypeScript 75.00%、CSS 25.00%"')
  })

  it('rejects an empty composition', () => {
    expect(() => renderLanguageStats([])).toThrow(/no tracked source files/)
  })
})

describe('trackedFiles', () => {
  it('reads staged sizes from the index instead of the working tree', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-language-stats-'))
    directories.push(directory)
    execFileSync('git', ['init', '-q'], { cwd: directory })
    writeFileSync(join(directory, 'staged.ts'), 'x'.repeat(100))
    execFileSync('git', ['add', 'staged.ts'], { cwd: directory })
    writeFileSync(join(directory, 'staged.ts'), 'x'.repeat(250))
    writeFileSync(join(directory, 'untracked.ts'), 'x'.repeat(999))

    expect(trackedFiles(directory)).toEqual([{ path: 'staged.ts', size: 100 }])
  })
})
