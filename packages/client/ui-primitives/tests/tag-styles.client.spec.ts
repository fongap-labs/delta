/**
 * Tag's palette as CSS text. CSS Modules resolve to class-name maps in the
 * component suites, so a tone whose rule is missing renders on the inherited
 * color and `tag.client.spec.tsx` — which asserts the `data-tone` attribute —
 * still passes. Only the stylesheet can prove each tone paints something.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/Tag.module.css', import.meta.url)), 'utf8')

const TONES = ['outline', 'solid', 'neutral', 'quiet', 'success', 'info', 'warning', 'danger'] as const

function declarations(tone: string): string {
  const rule = new RegExp(`\\.tag\\[data-tone='${tone}'\\]\\s*\\{([^}]*)\\}`).exec(css)
  if (rule === null) throw new Error(`Tag.module.css has no rule for the \`${tone}\` tone`)
  return rule[1] ?? ''
}

describe('Tag.module.css', () => {
  it.each(TONES)('gives the %s tone a rule that paints', (tone) => {
    expect(declarations(tone)).toMatch(/color:|background:|border:/)
  })

  it('paints every status tone from its own state surface and ink', () => {
    for (const [tone, state] of [
      ['success', 'success'], ['info', 'business'], ['warning', 'warn'], ['danger', 'error'],
    ] as const) {
      expect(declarations(tone)).toContain(`background: var(--delta-alias-state-${state}-surface-subtle)`)
      expect(declarations(tone)).toContain(`color: var(--delta-alias-state-${state}-primary)`)
    }
  })

  it('keeps the capsule geometry on the base rule, not per tone', () => {
    const base = /^\.tag \{([^}]*)\}/m.exec(css)?.[1] ?? ''
    expect(base).toContain('border-radius: var(--delta-radius-full)')
    expect(base).toContain('padding: var(--delta-space-0-25) var(--delta-space-2)')
    for (const tone of TONES) expect(declarations(tone)).not.toContain('border-radius')
  })
})
