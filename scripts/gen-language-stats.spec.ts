/** Language aggregation, rounding and grouping stay deterministic at display precision. */

import { describe, expect, it } from 'vitest'
import { languageShares, renderLanguageStats, roundedShares, type TrackedFile } from './gen-language-stats.ts'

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

describe('renderLanguageStats', () => {
  it('lists the four largest languages and groups the rest', () => {
    const shares = ['TypeScript', 'CSS', 'JavaScript', 'PowerShell', 'C', 'Python'].map((language, index) => ({
      language,
      bytes: 100 - index * 10,
      share: 0,
    }))

    const table = renderLanguageStats(shares)

    expect(table).toContain('| TypeScript |')
    expect(table).toContain('| PowerShell |')
    expect(table).toContain('| 其他（C、Python） |')
  })

  it('rejects an empty composition', () => {
    expect(() => renderLanguageStats([])).toThrow(/no tracked source files/)
  })
})
