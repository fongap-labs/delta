import { describe, expect, it } from 'vitest'
import type { LocalizedText } from '@deepseek-ai/dsh-package-manifest'
import { packageText, productBrandText, rowText } from '../src/client/presentation.ts'

const resolveText = (text: LocalizedText): string => typeof text === 'string' ? text : text.en ?? ''

describe('product metadata presentation', () => {
  it('presents upstream product names as Delta', () => {
    expect(productBrandText('Runtime plugin for the DeepSeek Harness')).toBe('Runtime plugin for Delta')
    expect(productBrandText('DSH SDK backend')).toBe('Delta SDK backend')
    expect(productBrandText('DSH-compatible bundle')).toBe('Delta-compatible bundle')
  })

  it('keeps technical identifiers unchanged', () => {
    const technical = 'Set DSH_HOME, read engines.dsh, and import @deepseek-ai/dsh-brand or __DSH_BOOT__.'
    expect(productBrandText(technical)).toBe(technical)
  })

  it('applies the product name to package and row metadata', () => {
    const meta = { title: 'DSH plugin', description: 'Adds a tool to the DeepSeek Harness' }
    expect(packageText({ name: '@deepseek-ai/dsh-example', meta }, resolveText)).toEqual({
      title: 'Delta plugin', description: 'Adds a tool to Delta', beta: false,
    })
    expect(rowText({ moduleName: '@deepseek-ai/dsh-example/row', meta }, resolveText)).toEqual({
      title: 'Delta plugin', description: 'Adds a tool to Delta',
    })
  })

  it('falls back to technical names when metadata has no display text', () => {
    expect(packageText({ name: '@deepseek-ai/dsh-example' }, resolveText)).toMatchObject({ title: '@deepseek-ai/dsh-example' })
    expect(rowText({ moduleName: '@deepseek-ai/dsh-example/row' }, resolveText)).toEqual({ title: '@deepseek-ai/dsh-example/row', description: undefined })
  })
})
