/**
 * Job row geometry as CSS text: CSS Modules resolve to class-name maps in the
 * component suite, so only the stylesheet proves that the chevron leaves its
 * presses to the row button, including once the open chevron rotates, and that
 * a row keeps one 28px line.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/JobsSection.module.css', import.meta.url)), 'utf8')

function rule(selector: string): string {
  const match = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  if (match === null) throw new Error(`JobsSection.module.css has no ${selector} rule`)
  return match[1] ?? ''
}

describe('JobsSection.module.css', () => {
  it('lets presses on the chevron reach the row button beneath it', () => {
    expect(rule('.chevron')).toMatch(/pointer-events:\s*none/)
    expect(rule('.chevronOpen')).toMatch(/transform:\s*rotate\(var\(--delta-angle-half-turn\)\)/)
  })

  it('keeps a job on one 28px line, with the stop target overhanging it', () => {
    expect(rule('.rowLine')).toMatch(/min-height:\s*var\(--delta-size-28\)/)
    expect(rule('.rowLine')).toMatch(/padding:\s*var\(--delta-space-1\)\s*var\(--delta-space-1-5\)/)
    expect(rule('.label')).toMatch(/line-height:\s*var\(--delta-line-height-20\)/)
    expect(rule('.stop')).toMatch(/height:\s*var\(--delta-size-24\)/)
    expect(rule('.stop')).toMatch(/margin:\s*calc\(-1 \* var\(--delta-space-0-5\)\) calc\(-1 \* var\(--delta-space-1\)\)/)
  })

  it('keeps the 28px line while the stop control is armed, its pill filling the row padding', () => {
    expect(rule('.stopArmed')).toMatch(/height:\s*var\(--delta-size-20\)/)
    expect(rule('.stopArmed')).toMatch(/margin:\s*0;/)
    expect(rule('.stopArmed')).toMatch(/padding:\s*0 var\(--delta-space-1-5\)/)
    expect(rule('.stopLabel')).toMatch(/line-height:\s*var\(--delta-line-height-18\)/)
  })
})
