/** Static ring declarations; browser interaction coverage lives in focus-rings.e2e.ts. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { INPUT_MODALITY, INPUT_MODALITY_ATTRIBUTE } from '../../ui-primitives/src/input-modality.ts'
import { packageStylesheets, parseRules, varReferences } from './stylesheet-scan.ts'

const COLOR = '--delta-alias-state-focus-ring'
const WIDTH = '--delta-focus-ring-width'
const RING_COLOR = `var(${COLOR})`
const css = readFileSync(new URL('../src/styles/focus.css', import.meta.url), 'utf8')
const rules = parseRules(css)
const properties = new Set(['outline', 'outline-color', 'box-shadow'])
const componentTokens = JSON.parse(readFileSync(new URL('../tokens/component.json', import.meta.url), 'utf8')) as { tokens: string[] }
const semanticTokens = JSON.parse(readFileSync(new URL('../tokens/semantic.json', import.meta.url), 'utf8')) as { tokens: string[] }
const themeTokens = ['light', 'dark'].map(theme => JSON.parse(
  readFileSync(new URL(`../themes/${theme}.json`, import.meta.url), 'utf8'),
) as { tokens: Record<string, string> })

function ringColorViolations(source: string): string[] {
  const violations: string[] = []
  for (const rule of parseRules(source)) {
    if (!rule.selectors.some(selector => /:focus(?:-visible)?\b/.test(selector))) continue
    for (const [property, value] of rule.declarations) {
      if (!properties.has(property)) continue
      const tokens = varReferences(value)
      const colorTokens = tokens.filter(token => token.startsWith('--delta-alias-'))
      const hasSharedColor = colorTokens.includes(COLOR)
      const colorless = /^(none|transparent|currentcolor|inherit)$/i.test(value)
      const systemColor = /\b(?:highlight|canvastext|buttontext|graytext)\b/i.test(value)
      if (colorTokens.some(token => token !== COLOR) || (!hasSharedColor && !colorless && !systemColor)) {
        violations.push(`${rule.selectors.join(', ')} { ${property}: ${value} }`)
      }
    }
  }
  return violations
}

describe('focus styles', () => {
  it('defines focus geometry and color through shared theme tokens without outline style', () => {
    expect(componentTokens.tokens).toContain(WIDTH)
    expect(semanticTokens.tokens).toContain(COLOR)
    expect(themeTokens.map(({ tokens }) => [tokens[WIDTH], tokens[COLOR]])).toEqual([
      ['var(--delta-size-2)', 'var(--delta-alias-state-business-primary)'],
      ['var(--delta-size-2)', 'var(--delta-alias-state-business-primary)'],
    ])
    // Naming the width is what keeps an undeclared ring at the standard geometry instead of
    // Chromium's `auto 1px`; omitting the style is what keeps `outline: none` paintless.
    expect(rules.find(rule => rule.selectors.includes(':focus-visible'))?.declarations)
      .toEqual([['outline-color', RING_COLOR], ['outline-width', `var(${WIDTH})`]])
    expect(rules.flatMap(rule => rule.declarations).map(([property]) => property)).not.toContain('outline-style')
    expect(rules.flatMap(rule => rule.declarations).map(([property]) => property)).not.toContain('outline')
  })

  it('pairs pointer suppression with the modality publisher and leaves editable controls alone', () => {
    const selector = `html[${INPUT_MODALITY_ATTRIBUTE}='${INPUT_MODALITY.pointer}'] body :focus-visible:not(:read-write)`
    expect(rules.find(rule => rule.selectors.includes(selector))?.declarations)
      .toEqual([['outline-color', 'transparent']])
    expect(rules.flatMap(rule => rule.declarations).some(([property]) => property === 'box-shadow')).toBe(false)
  })

  it('rejects a non-blue ring and a keyboard ring that bypasses pointer suppression', () => {
    expect(ringColorViolations('.a:focus-visible { outline: 2px solid red; }')).toHaveLength(1)
    expect(ringColorViolations('.a:focus { box-shadow: 0 0 0 2px var(--delta-alias-brand-primary); }'))
      .toHaveLength(1)
    expect(ringColorViolations('.a:focus-visible .label { outline: 2px solid var(--delta-alias-state-business-primary); }'))
      .toHaveLength(1)
    expect(ringColorViolations(`.a:focus-visible::after { outline: 2px solid ${RING_COLOR}; }`)).toEqual([])
  })

  it('uses the shared ring color throughout a non-empty client stylesheet corpus', () => {
    const files = packageStylesheets().filter(file => file.includes('/packages/client/'))
    expect(files.length).toBeGreaterThan(0)
    const failures = files.flatMap(file => ringColorViolations(readFileSync(file, 'utf8')).map(value => `${file}: ${value}`))
    expect(failures).toEqual([])
  })
})
