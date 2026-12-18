import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { PERSONA_PREFIX_SECTION, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { afterEach, describe, expect, it } from 'vitest'
import * as ProductBrandEntry from '../src/index.ts'
import * as ProductBrand from '../src/identity.ts'

const contexts: Context[] = []

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
})

async function mounted(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ProductBrandEntry)
  return ctx
}

describe('@delta/product-brand', () => {
  it('replaces the upstream identity section and keeps the prompt free of upstream product names', async () => {
    const ctx = await mounted()
    const assembly = await ctx.systemPrompt.assemble()
    const identity = assembly.sections.find(section => section.name === 'harness:identity')

    expect(identity?.text).toBe(ProductBrand.SYSTEM_IDENTITY)
    expect(identity?.text).toContain('Delta')
    expect(renderPrompt(assembly)).not.toMatch(/DeepSeek Harness|\bDSH\b/u)
  })

  it('registers product and introduction variables for deployment personas', async () => {
    const ctx = await mounted()
    ctx.systemPrompt.section({ name: 'test:persona', order: 5000, text: '{{delta_product}}\n\n{{delta_agent_introduction}}' })
    const assembly = await ctx.systemPrompt.assemble()

    expect(assembly.variables).toMatchObject({
      delta_product: ProductBrand.PRODUCT_NAME,
      delta_agent_introduction: ProductBrand.AGENT_INTRODUCTION.en,
    })
    expect(renderPrompt(assembly)).toContain(ProductBrand.AGENT_INTRODUCTION.en)
  })

  it('resolves the product variable inside a complete persona', async () => {
    const ctx = await mounted()
    ctx.systemPrompt.section({
      name: PERSONA_PREFIX_SECTION,
      order: 0,
      text: 'You are a helpful software engineer assistant working in {{delta_product}}.',
      complete: true,
    })
    const assembly = await ctx.systemPrompt.assemble()

    expect(renderPrompt(assembly)).toBe('You are a helpful software engineer assistant working in Delta.')
    expect(assembly.sections[0]?.complete).toBe(true)
  })

  it('keeps compatibility identifiers out of the brand text', () => {
    expect(Object.values(ProductBrand.COMPATIBILITY_IDENTIFIERS)).toEqual(expect.arrayContaining(['dsh', 'DELTA_HOME', 'DSH_HOME', 'engines.dsh']))
    expect(ProductBrand.PRODUCT_NAME).toBe('Delta')
    expect(ProductBrand.AGENT_ROLE).toBe('lead')
    expect(ProductBrand.AGENT_INTRODUCTION.zh).toContain('Delta 的主代理')
  })
})
