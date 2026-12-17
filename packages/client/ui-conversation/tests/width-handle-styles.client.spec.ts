import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const conversationCss = readFileSync(fileURLToPath(new URL(
  '../src/client/skeleton/ConversationRoot.module.css',
  import.meta.url,
)), 'utf8')

/** Return one stylesheet rule body for an exact class selector. */
function rule(css: string, selector: string): string {
  const match = new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`, 's').exec(css)
  expect(match, `missing ${selector} rule`).not.toBeNull()
  return match?.[1] ?? ''
}

describe('conversation width handle styles', () => {
  it('keeps the gutter hit target narrow', () => {
    for (const side of ['left', 'right']) {
      expect(conversationCss).toMatch(new RegExp(`\\.widthHandle\\[data-side='${side}'\\]\\s*\\{[^}]*width:\\s*min\\(\\s*var\\(--delta-size-10\\)`, 's'))
    }
  })

  it('keeps the hover indicator compact', () => {
    const indicator = rule(conversationCss, '.widthHandle::after')
    expect(indicator).toMatch(/width:\s*var\(--delta-size-2\)/)
    expect(indicator).toContain('var(--delta-alias-scrollbar-bg-l1)')
    expect(indicator).not.toContain('var(--delta-alias-scrollbar-hover-l1)')
    expect(indicator).toContain('var(--delta-width-handle-pointer-y, 50%) - var(--delta-size-36)')
    expect(indicator).toContain('var(--delta-width-handle-pointer-y, 50%) + var(--delta-size-36)')
  })

  it('keeps one stacking rank below the composer in every drag state', () => {
    expect(rule(conversationCss, '.widthHandle')).toMatch(/z-index:\s*0;/)
    expect(conversationCss).not.toMatch(/\.widthHandle\[[^\]]*\][^{]*\{[^}]*z-index/s)
  })
})
