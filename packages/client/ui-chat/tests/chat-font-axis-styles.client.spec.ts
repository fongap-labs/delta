/**
 * The chat flow's font-size-axis adoption as CSS text. jsdom has no layout,
 * so these read the declarations that make think text, compaction rows, the
 * message clock, and the icon-action buttons follow the Settings font-size
 * preference through --delta-content-font-size / --delta-content-font-delta.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/client/chat/${name}`, import.meta.url)), 'utf8')

function declarationsFrom(source: string, selector: string): string[] {
  const declarationText = source.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const rule = new RegExp(`(?:^|[{}])\\s*${selector.replace(/[.[\]():*+^$\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(declarationText)
  if (rule === null) throw new Error(`no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

describe('chat flow font-size axis', () => {
  it('think text reads the secondary tier (one step under the body size)', () => {
    const css = read('ReasoningRow.module.css')
    expect(declarationsFrom(css, '.summary')).toEqual(expect.arrayContaining([
      'font-size: var(--delta-content-font-size-secondary, var(--delta-font-size-13))',
      'line-height: calc(var(--delta-line-height-20) + var(--delta-content-font-delta-secondary, 0px))',
      'white-space: nowrap',
    ]))
    expect(declarationsFrom(css, '.summaryText')).toEqual(expect.arrayContaining([
      'overflow: hidden',
      'text-overflow: ellipsis',
    ]))
  })

  it('command and context summaries read the secondary tier on the shared row line', () => {
    expect(declarationsFrom(read('CommandStatusRow.module.css'), '.summary')).toEqual(expect.arrayContaining([
      'font-size: var(--delta-content-font-size-secondary, var(--delta-font-size-13))',
      'line-height: calc(var(--delta-line-height-24) + var(--delta-content-font-delta, 0px))',
    ]))
    const context = read('ContextInjectionRow.module.css')
    for (const selector of ['.source', '.summary']) {
      expect(declarationsFrom(context, selector)).toEqual(expect.arrayContaining([
        'font-size: var(--delta-content-font-size-secondary, var(--delta-font-size-13))',
        'line-height: calc(var(--delta-line-height-24) + var(--delta-content-font-delta, 0px))',
      ]))
    }
  })

  it('the message clock and action glyphs scale with the text they serve', () => {
    const actions = read('MessageIconActions.module.css')
    // The user clock reads the secondary tier. The assistant tail is one
    // further pixel down, matching its usage trigger and supporting metadata.
    expect(declarationsFrom(actions, '.timeStart')).toEqual(expect.arrayContaining([
      'font-size: var(--delta-content-font-size-secondary, var(--delta-font-size-13))',
    ]))
    expect(declarationsFrom(actions, '.timeEnd')).toEqual(expect.arrayContaining([
      'font-size: calc(var(--delta-content-font-size-secondary, var(--delta-font-size-13)) - var(--delta-font-size-1))',
    ]))
    expect(declarationsFrom(actions, '.action svg')).toEqual(expect.arrayContaining([
      'width: calc(var(--delta-size-15) + var(--delta-content-font-delta, 0px))',
      'height: calc(var(--delta-size-15) + var(--delta-content-font-delta, 0px))',
    ]))
  })

  it('compaction rows follow the axis like the disclosure rows they mirror', () => {
    const css = read('MessageItem.module.css')
    for (const selector of ['.compactionTitle', '.compactionSummary']) {
      expect(declarationsFrom(css, selector)).toEqual(expect.arrayContaining([
        'font-size: var(--delta-content-font-size-secondary, var(--delta-font-size-13))',
        'line-height: calc(var(--delta-line-height-24) + var(--delta-content-font-delta, 0px))',
      ]))
    }
    expect(declarationsFrom(css, '.compactionLeading svg')).toEqual(expect.arrayContaining([
      'width: calc(var(--delta-size-14) + var(--delta-content-font-delta, 0px))',
      'height: calc(var(--delta-size-14) + var(--delta-content-font-delta, 0px))',
    ]))
  })

  it('the inherited-history caption glyph scales with its label', () => {
    expect(declarationsFrom(read('MessageItem.module.css'), '.inheritedHistoryIcon')).toEqual(expect.arrayContaining([
      'width: calc(var(--delta-size-14) + var(--delta-content-font-delta, 0px))',
      'height: calc(var(--delta-size-14) + var(--delta-content-font-delta, 0px))',
    ]))
  })

  it('expanded bodies indent by 22px + delta so content stays under the shifted title start', () => {
    // The DisclosureRow title starts at leading (16 + delta) + gap 6; a fixed
    // 22px indent would misalign at every non-default size.
    const indent = 'calc(22px + var(--delta-content-font-delta, 0px))'
    expect(declarationsFrom(read('ReasoningRow.module.css'), '.thinkBody'))
      .toEqual(expect.arrayContaining([`padding: 4px 0 4px ${indent}`]))
    expect(declarationsFrom(read('ContextInjectionRow.module.css'), '.body'))
      .toEqual(expect.arrayContaining(['margin: var(--delta-space-1) 0 0 calc(var(--delta-space-5-5) + var(--delta-content-font-delta, 0px))']))
  })

  it('the usage-details trigger reads the secondary tier like its clock label', () => {
    const css = read('TurnUsagePanel.module.css')
    expect(declarationsFrom(css, '.trigger')).toEqual(expect.arrayContaining([
      'font-size: calc(var(--delta-content-font-size-secondary, var(--delta-font-size-13)) - var(--delta-font-size-1))',
      'line-height: calc(var(--delta-line-height-24) + var(--delta-content-font-delta, 0px))',
    ]))
  })

  it('the usage pill sizes its glyph and hit height like the sibling action buttons', () => {
    // The pill sits in the icon row right of the branch action; its data glyph
    // and 28px hit height follow the same delta rule as `.action` so the row
    // stays one height at every font size.
    const css = read('TurnUsagePanel.module.css')
    expect(declarationsFrom(css, '.trigger')).toEqual(expect.arrayContaining([
      'height: calc(var(--delta-size-28) + var(--delta-content-font-delta, 0px))',
      'white-space: nowrap',
      'min-width: 0',
    ]))
    expect(declarationsFrom(css, '.trigger svg')).toEqual(expect.arrayContaining([
      'width: calc(var(--delta-size-15) + var(--delta-content-font-delta, 0px))',
      'height: calc(var(--delta-size-15) + var(--delta-content-font-delta, 0px))',
    ]))
    // A narrow column trims the pill label to an ellipsis instead of letting
    // it overflow or widen the chat column.
    expect(declarationsFrom(css, '.label')).toEqual(expect.arrayContaining([
      'min-width: 0',
      'overflow: hidden',
      'text-overflow: ellipsis',
    ]))
  })

  it('narrow viewports collapse the stat pills to the action-button circle', () => {
    // Below 480px the label hides and the pill takes the sibling `.action`
    // geometry (28px width, 6px padding, centered glyph); the -6px
    // label-padding rebate between adjacent pills resets so the icon pair
    // keeps the row's plain 8px rhythm instead of overlapping.
    const css = read('TurnUsagePanel.module.css')
    const narrow = /@media \(--delta-breakpoint-phone\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    expect(narrow).toMatch(/\.trigger \{[^}]*justify-content: center/)
    expect(narrow).toMatch(/\.trigger \{[^}]*width: calc\(var\(--delta-size-28\) \+ var\(--delta-content-font-delta, 0px\)\)/)
    expect(narrow).toMatch(/\.trigger \{[^}]*padding: var\(--delta-space-1-5\)/s)
    expect(narrow).toMatch(/\.trigger \.label \{[^}]*display: none/)
    expect(narrow).toMatch(/\.root \+ \.root \{[^}]*margin-left: 0/)
  })

  it('non-latest turn tails hide the whole actions row until hover or focus', () => {
    // TurnTailNodeView tags its root data-actions-reveal='hover' for every
    // turn but the latest; the gate lives under @media (hover: hover) so
    // no-hover devices keep the row visible. 'always' has no rule at all —
    // absence, not an override, keeps the latest turn's row shown.
    const css = read('MessageIconActions.module.css')
    expect(css).toContain("[data-actions-reveal='hover'] .actions,")
    expect(css).toMatch(/\) \.actions \{\s*opacity: 0/)
    expect(css).toContain("[data-actions-reveal='hover']:hover .actions,")
    expect(css).toContain("[data-actions-reveal='hover']:focus-within .actions,")
    expect(css).toMatch(/\):focus-within \.actions \{\s*opacity: 1/)
    expect(css).not.toContain("[data-actions-reveal='always']")
  })

  it('uses flow sibling selectors to reveal only the latest user-authored row', () => {
    const css = read('MessageIconActions.module.css')
    const userKinds = ":is([data-chat-flow-kind='user'], [data-chat-flow-kind='steering'])"
    expect(css).toContain(`${userKinds}:has(\n    ~ ${userKinds}\n  ) .actions`)
    expect(css).toContain('):hover .actions')
    expect(css).toContain('):focus-within .actions')
  })

  it('keeps empty outer Seats in flow without adding height or sibling gaps', () => {
    const css = read('ChatView.module.css')
    const emptySelector = '.flowItem:is(:empty, :has(> [data-slot="conversation.chat.node"]:empty))'
    const empty = declarationsFrom(css, emptySelector)
    expect(empty).toContain('height: 0')
    expect(empty).not.toContain('display: none')
    expect(css).toContain(`:is(.column, :global([data-slot="conversation.chat.flow"])) > :not([hidden]):not(.textInteraction):not(${emptySelector})`)
    expect(css).toContain(`~ :not([hidden]):not(.textInteraction):not(${emptySelector})`)
  })

  it('the interrupted-turn tag stays fixed like the dense token variants', () => {
    // 11px would fall to an illegible 9px at the 12px floor; the tag is
    // exempt from the axis the same way small/code tokens are.
    expect(declarationsFrom(read('AssistantMarkdown.module.css'), '.stopped')).toEqual(expect.arrayContaining([
      'font-size: var(--delta-font-size-11)',
      'line-height: var(--delta-line-height-18)',
    ]))
  })
})
