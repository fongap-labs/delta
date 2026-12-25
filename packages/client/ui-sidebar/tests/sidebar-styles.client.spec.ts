/** Sidebar shell style contracts shared with its slot-owned controls. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/SidebarRoot.module.css', import.meta.url)), 'utf8')

/**
 * Declarations of one exact selector, keyed by property.
 * @param selector - exact selector text.
 * @returns the normalized declarations, or undefined when absent.
 */
function declarations(selector: string): Map<string, string> | undefined {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  for (const [, selectorList = '', body = ''] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectorList.split(',').map(value => value.trim()).includes(selector)) continue
    const found = new Map<string, string>()
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      found.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim().replace(/\s+/g, ' '))
    }
    return found
  }
  return undefined
}

/**
 * Every declared selector, including those inside at-rule blocks.
 * @returns the selector text of each comma-separated part.
 */
function declaredSelectors(): string[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .flatMap(([, selectorList = '']) => selectorList.split(',').map(value => value.trim()))
}

/** Declarations of the reduced-motion block, which disables every rail animation. */
function reducedMotion(): string {
  return css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*)\n\}/u)?.[1] ?? ''
}

/** The renderer's `display: contents` anchor for the sidebar session action HOC slot. */
const SLOT_ANCHOR = ":global([data-slot='sidebar.session.action'])"
/** The shell's New-session button and the occupant's controls: the anchor's children, each matched once. */
const ROW_CONTENT = `.railIn .newSessionRow > ${SLOT_ANCHOR} > *`
/** The rail rule as a plain selector a DOM can match, with the CSS-module escape removed. */
const ROW_CONTENT_SELECTOR = ROW_CONTENT.replace(SLOT_ANCHOR, "[data-slot='sidebar.session.action']")

describe('SidebarRoot.module.css', () => {
  it('keeps expanded navigation rows readable without shrinking the collapsed rail spacing', () => {
    expect(declarations('.panelList')?.get('gap')).toBe('var(--delta-space-0-25)')
    expect(declarations('.collapsed .panelList')?.get('gap')).toBe('var(--delta-space-3)')
  })

  it('fits expanded navigation into compact rows while retaining 36px rail controls', () => {
    const row = declarations('.panelRow')
    expect(row?.get('min-height')).toBe('var(--delta-size-32)')
    expect(row?.get('padding')).toBe('var(--delta-space-1) calc(var(--delta-sidebar-row-padding) - var(--delta-sidebar-paint-inset))')
    expect(row?.get('line-height')).toBe('var(--delta-line-height-22)')
    expect(row?.get('box-sizing')).toBe('border-box')
    expect(row?.get('border')).toBe('none')
    expect(declarations('.collapsed .panelRow')?.get('width')).toBe('var(--delta-size-36)')
    expect(declarations('.collapsed .panelRow')?.get('height')).toBe('var(--delta-size-36)')
    expect(declarations('.collapsed .panelRow')?.get('padding')).toBe('0')
  })

  it('keeps the unpin button within the compact panel row', () => {
    const unpin = declarations('.panelUnpin')
    expect(unpin?.get('top')).toBe('var(--delta-size-1)')
    expect(unpin?.get('height')).toBe('var(--delta-size-28)')
  })

  it('owns a shared scrollport whose gaps scroll away', () => {
    const root = declarations('.root')
    const scrollport = declarations('.scrollArea')
    expect(root?.get('--delta-sidebar-inline-padding')).toBe('var(--delta-space-2)')
    expect(root?.get('--delta-sidebar-row-padding')).toBe('var(--delta-space-3)')
    expect(root?.get('--delta-sidebar-label-gap')).toBe('var(--delta-space-1-5)')
    expect(root?.get('--delta-sidebar-paint-inset')).toBe('var(--delta-size-3)')
    expect(root?.get('padding')).toBe('var(--delta-space-1-5) var(--delta-sidebar-inline-padding) var(--delta-space-1)')
    expect(declarations('.scrollRegion')?.get('min-height')).toBe('0')
    expect(declarations('.root:not(.collapsed) .scrollRegion')?.get('container-type')).toBe('size')
    expect(declarations('.scrollRegion')?.get('container-type')).toBeUndefined()
    expect(scrollport?.get('display')).toBe('grid')
    expect(scrollport?.get('overflow-y')).toBe('auto')
    expect(scrollport?.get('overflow-x')).toBe('hidden')
    expect(scrollport?.get('grid-template-columns')).toBe('4px minmax(0, 1fr) calc(var(--delta-sidebar-inline-padding) - 2px)')
    expect(scrollport?.get('grid-template-rows')).toBe('8px max-content 2px max-content')
    expect(declarations('.scrollRegion')?.get('margin-top')).toBe('var(--delta-space-1)')
    expect(declarations('.collapsed .scrollRegion')?.get('margin-top')).toBe('0')
    expect(scrollport?.get('margin-left')).toBe('calc(-1 * var(--delta-space-1))')
    expect(scrollport?.get('margin-right')).toBe('calc(var(--delta-size-2) - var(--delta-sidebar-inline-padding))')
    expect(scrollport?.get('scroll-padding-block')).toBeUndefined()
    expect(declarations('.panelList')?.get('grid-row')).toBe('2')
    expect(declarations('.regionArea')?.get('grid-row')).toBe('4')
    expect(declarations('.regionArea')?.get('overflow')).toBeUndefined()
    expect(declarations('.regionArea')?.get('margin-right')).toBeUndefined()
    expect(declarations('.regionArea')?.get('flex')).toBeUndefined()
    expect(declarations('.collapsed .regionArea')?.get('flex')).toBe('1')
    expect(declarations('.collapsed .regionArea')?.get('margin-left')).toBeUndefined()
    expect(declarations('.collapsed .regionArea')?.get('margin-right')).toBeUndefined()
    expect(declarations('.collapsed .regionArea')?.get('padding-left')).toBeUndefined()
    expect(declarations('.scrollFade')?.get('height')).toBe('var(--delta-size-24)')
    expect(declarations('.collapsed .scrollArea')?.get('overflow')).toBe('visible')
    expect(declarations('.collapsed .scrollArea')?.get('margin')).toBe('0')
  })

  it('hides the expanded viewport scrollbar and publishes its scroll state to the section', () => {
    const expanded = declarations('.root:not(.collapsed) .scrollArea')
    expect(expanded?.get('container-type')).toBe('scroll-state')
    expect(expanded?.get('scrollbar-width')).toBe('none')
    expect(declarations('.root:not(.collapsed) .scrollArea::-webkit-scrollbar')?.get('display')).toBe('none')
  })

  it('keeps the reviewed expanded spacing separate from rail and caption controls', () => {
    expect(declarations('.headerRow')?.get('padding')).toBe('var(--delta-space-2) 0 var(--delta-space-2) var(--delta-space-2)')
    expect(declarations('.headerRow')?.get('margin-bottom')).toBe('0')
    expect(declarations('.newSessionRow')?.get('margin')).toBe('0 var(--delta-sidebar-paint-inset) var(--delta-space-0-5)')
    expect(declarations('.newSession')?.get('margin')).toBe('0')
    expect(declarations('.newSessionContent')?.get('justify-content')).toBe('flex-start')
    expect(declarations(":global(html[data-platform='darwin']:not([data-fullscreen])) .root:not(.collapsed) > .topStrip > .toggle")?.get('transform')).toBe('translateX(var(--delta-size-4))')
    expect(css).not.toContain(':not(.fading)')
    expect(declarations(':global([data-windows-titlebar]) .root .headerRow')?.get('height')).toBe('0')
    expect(declarations(':global([data-windows-titlebar]) .root:not(.collapsed) .newSessionRow')?.get('margin-top')).toBe('var(--delta-space-1)')
    expect(declarations(':global([data-windows-titlebar]) .root:not(.collapsed) .newSessionRow')?.has('margin-left')).toBe(false)
    expect(declarations(':global([data-windows-titlebar]) .historyButton')?.get('width')).toBe('var(--delta-windows-titlebar-height)')
    expect(declarations(':global([data-windows-titlebar]) .historyBack')?.get('left')).toBe('calc(var(--delta-space-3) + var(--delta-windows-titlebar-height) + var(--delta-space-2))')
    expect(declarations(':global([data-windows-titlebar]) .historyForward')?.get('left')).toBe('calc(var(--delta-space-3) + var(--delta-windows-titlebar-height) + var(--delta-space-2) + var(--delta-windows-titlebar-height) + var(--delta-space-2))')
    expect(declarations(':global([data-windows-titlebar]) .collapsed .newSessionRow')?.get('display')).toBe('none')
    expect(declarations('.topStrip')?.get('height')).toBe('var(--delta-size-52)')
    expect(declarations('.root.collapsed')?.get('padding')).toBe('var(--delta-space-4-5) var(--delta-space-2-5) var(--delta-space-1-5)')
  })

  it('moves the upper controls while the settings seat only fades', () => {
    const animation = 'rail-in var(--delta-transition-duration-150ms) var(--delta-ease-in-out) backwards'
    for (const selector of [
      '.railIn .iconButton',
      ROW_CONTENT,
      '.railIn .regionArea',
    ]) {
      expect(declarations(selector)?.get('animation')).toBe(animation)
    }
    expect(declarations('.railIn .footArea')?.get('animation')).toBe(
      'rail-fade-in var(--delta-transition-duration-150ms) var(--delta-ease-in-out) backwards',
    )
    expect(css).toMatch(
      /@keyframes rail-in\s*\{\s*from\s*\{\s*opacity: 0;\s*transform: translateX\(49px\);\s*}\s*}/,
    )
    expect(css).toMatch(/@keyframes rail-fade-in\s*\{\s*from\s*\{\s*opacity: 0;\s*}\s*}/)
  })

  it('fades the New Session row through its slot anchor without reaching into either button', () => {
    // The row renders its content through the HOC slot, so the renderer's
    // display:contents anchor is the row's only child; the shell's New-session
    // button and the occupant's own controls are the anchor's children.
    expect(declarations(ROW_CONTENT)?.get('animation')).toBe('rail-in var(--delta-transition-duration-150ms) var(--delta-ease-in-out) backwards')
    expect(reducedMotion()).toContain(ROW_CONTENT)
    for (const selector of declaredSelectors()) {
      if (!selector.includes('.newSessionRow')) continue
      // A bare star under the row matches the boxless anchor, so nothing animates.
      expect(selector).not.toMatch(/\.newSessionRow\s*>\s*\*/u)
      // A second bare star step also matches .newSessionLabelMask and
      // .newSessionShortcut inside the button, which would run rail-in twice on it.
      expect(selector).not.toMatch(/>\s*\*\s*>\s*\*/u)
      expect(selector).not.toContain('.newSessionLabelMask')
      expect(selector).not.toContain('.newSessionShortcut')
    }
  })

  it('matches exactly the two buttons the slot anchor holds', () => {
    // The renderer's outlet anchor is a display:contents div; the shell's
    // New-session button and the occupant's control are its element children.
    const { document } = new JSDOM(`
      <div class="railIn">
        <div class="newSessionRow">
          <div data-slot="sidebar.session.action" style="display: contents">
            <button class="newSession">
              <span class="newSessionLabelMask"><span class="newSessionContent"></span></span>
              <span class="newSessionShortcut"></span>
            </button>
            <button class="trigger"></button>
          </div>
        </div>
      </div>`).window
    const matched = [...document.querySelectorAll<HTMLElement>(ROW_CONTENT_SELECTOR)]
    expect(matched.map(element => element.className)).toEqual(['newSession', 'trigger'])
    // A bare child step matches only the boxless anchor, so nothing would animate.
    expect(document.querySelectorAll('.railIn .newSessionRow > *')).toHaveLength(1)
  })

  it('gives shell rail controls the same base anchor for their shared translation', () => {
    expect(declarations('.collapsed .headerRow')?.get('justify-content')).toBe('flex-start')
    expect(declarations('.collapsed .newSessionRow')?.get('align-items')).toBe('flex-start')
    expect(declarations('.collapsed .newSession')?.get('width')).toBe('var(--delta-size-36)')
  })

  it('lays panel trailing content out after the title like a Session row, reserving no room without content', () => {
    const trailing = declarations('.panelTrailing')
    expect(trailing?.get('flex')).toBe('none')
    expect(trailing?.get('margin-left')).toBe('auto')
    expect(trailing?.has('position')).toBe(false)
    expect(declarations('.panelEntryWide .panelRow')?.get('padding-right')).toBe('var(--delta-size-38)')
    expect(css).not.toMatch(/\.panelTrailing:(?:not\()?:?empty/)
    expect(css).not.toMatch(/\.panelRow\s*\{[^}]*padding-right:\s*72px/)
  })

  it('rests panel trailing content in the unpin action\'s place where the pointer hovers, and swaps the two on hover or keyboard focus', () => {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
    // The block that also reveals the unpin action on hover.
    const hover = /@media \(hover: hover\) \{((?:[^{}]*\{[^{}]*\})*[^{}]*\.panelUnpin \{ opacity: 0; \}(?:[^{}]*\{[^{}]*\})*)\s*\}/.exec(withoutComments)?.[1] ?? ''
    const rule = (selector: string): string => new RegExp(`${selector.replace(/[.()[\]:]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(hover)?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
    // 7px to the unpin glyph's trailing edge and 31px of content box fill the 32px a row keeps for the action elsewhere.
    expect(rule('.panelEntryWide .panelRow')).toBe('padding-right: var(--delta-size-7);')
    expect(rule('.panelEntryWide .panelTrailing')).toBe('justify-content: flex-end; min-width: 31px;')
    // Only a row that has the action hides its content, on hover and on keyboard focus alike.
    expect(hover.replace(/\s+/g, ' ')).toContain(
      '.panelEntry:has(.panelUnpin):hover .panelTrailing, .panelEntry:has(.panelUnpin):has(:focus-visible) .panelTrailing { opacity: 0; }',
    )
    // Outside that block, where the action always shows, the content stays before the 38px.
    expect(withoutComments.replace(hover, '')).not.toMatch(/\.panelTrailing[^{}]*\{[^{}]*(?:opacity|min-width)/)
  })

  it('pins panel trailing content over the collapsed rail icon\'s top trailing corner', () => {
    const collapsed = declarations('.collapsed .panelTrailing')
    expect(collapsed?.get('position')).toBe('absolute')
    expect(collapsed?.get('right')).toBe('var(--delta-size-5)')
    expect(collapsed?.get('top')).toBe('var(--delta-size-5)')
  })
})
