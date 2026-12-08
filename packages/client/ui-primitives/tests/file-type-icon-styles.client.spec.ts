/** FileTypeIcon's default per-category palette as CSS text. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { CodeFileType, FileType } from '@deepseek-ai/dsh-client-ui-primitives'

const css = readFileSync(fileURLToPath(new URL('../src/FileTypeIcon.module.css', import.meta.url)), 'utf8')
const themeCss = readFileSync(fileURLToPath(new URL('../../ui-theme/src/styles/design-platform.css', import.meta.url)), 'utf8')

type TraditionalFileType = Exclude<FileType, CodeFileType>

const TYPE_COLORS: Readonly<Record<TraditionalFileType, string>> = {
  code: 'var(--delta-file-type-code)',
  excel: 'var(--delta-file-type-excel)',
  folder: 'var(--delta-file-type-folder)',
  html: 'var(--delta-file-type-html)',
  image: 'var(--delta-file-type-image)',
  markdown: 'var(--delta-file-type-markdown)',
  other: 'var(--delta-file-type-other)',
  pdf: 'var(--delta-file-type-pdf)',
  ppt: 'var(--delta-file-type-powerpoint)',
  video: 'var(--delta-file-type-video)',
  word: 'var(--delta-file-type-word)',
}

describe('FileTypeIcon.module.css', () => {
  it.each(Object.entries(TYPE_COLORS) as [TraditionalFileType, string][])(
    '%s has its own default color',
    (type, color) => {
      const rule = css.match(new RegExp(`\\.${type}\\s*\\{([^}]*)\\}`))?.[1]
      expect(rule).toContain(`--delta-file-type-default-color: ${color}`)
    },
  )

  it('keeps the caller override and violet image role on named variables', () => {
    expect(css).toContain('color: var(--delta-file-type-icon-color, var(--delta-file-type-default-color))')
    expect(css).toContain('--delta-file-type-default-color: var(--delta-file-type-image)')
    expect(themeCss).toContain('--delta-file-type-image: var(--delta-static-violet-450);')
  })
})
