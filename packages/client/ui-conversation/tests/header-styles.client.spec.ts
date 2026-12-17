/** Conversation navigation spacing preserves the right-pane header alignment. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/skeleton/ConversationRoot.module.css', import.meta.url), 'utf8')

describe('conversation header geometry', () => {
  it('removes the extra tab inset only in narrow Web windows', () => {
    const narrow = /@media \(--delta-breakpoint-mobile\) \{([\s\S]*?)\n\}/.exec(css)?.[1]
    expect(narrow).toContain(':global(html:not([data-platform])) .tabs')
    expect(narrow).toContain('padding-left: 0')
  })

  it('keeps the single-line header at the shared 76px height', () => {
    expect(css.match(/\.header\s*\{([^}]*)\}/)?.[1]).toContain('min-height: var(--delta-size-76)')
    expect(css.match(/\.viewTabs\s*\{([^}]*)\}/)?.[1]).toContain('min-height: 25px')
    // The tab's 35px press target sits above its 25px row through a negative top margin.
    expect(css.match(/\.tab\s*\{([^}]*)\}/)?.[1]).toContain('min-height: var(--delta-size-35)')
    expect(css.match(/\.tab\s*\{([^}]*)\}/)?.[1]).toContain('margin: var(--delta-space-negative-2-5) calc(-1 * var(--delta-tab-hit-inline)) 0')
    expect(css.match(/\.tab\s*\{([^}]*)\}/)?.[1]).toContain('padding: var(--delta-space-2-5) var(--delta-tab-hit-inline) var(--delta-space-2-25)')
  })

  it('clips overflowing title actions and fades them inside the gap before the next control', () => {
    const cluster = css.match(/\.titleCluster\s*\{([^}]*)\}/)?.[1]
    expect(cluster).toContain('overflow: clip')
    expect(cluster).toContain('--title-cluster-fade: var(--delta-size-20)')
    expect(cluster).toContain('margin: var(--delta-space-negative-1) calc(-1 * var(--title-cluster-fade)) var(--delta-space-negative-1) var(--delta-space-negative-1)')
    expect(cluster).toContain('padding: var(--delta-space-1) var(--title-cluster-fade) var(--delta-space-1) var(--delta-space-1)')
    expect(cluster).toContain('mask-image: linear-gradient(to left, transparent calc(0.3 * var(--title-cluster-fade)), #000 var(--title-cluster-fade))')
    expect(css.match(/^\.headerUtilities\s*\{([^}]*)\}/m)?.[1]).toContain('margin-left: var(--delta-space-5)')
    expect(css.match(/\.titleCluster:has\(\+ \.headerUtilities:empty\)\s*\{([^}]*)\}/)?.[1]).toContain('--title-cluster-fade: var(--delta-size-8)')
    expect(css.match(/^\.headerCorner\s*\{([^}]*)\}/m)?.[1]).toContain('margin-left: var(--delta-space-2)')
  })

  it('uses 32px between view labels without changing the action gap', () => {
    expect(css.match(/\.viewTabs\s*\{([^}]*)\}/)?.[1]).toContain('gap: var(--delta-space-8)')
    expect(css.match(/\.tabs\s*\{([^}]*)\}/)?.[1]).toContain('gap: var(--delta-space-4) var(--delta-space-5)')
  })
})
