/**
 * Delta product identity plugin: registers the product identity section and
 * the prompt variables deployment personas use. The identity constants live in
 * ./identity.ts, so this entry exports only what the Loader consumes.
 * @module @delta/product-brand
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import {
  AGENT_INTRODUCTION,
  INTRODUCTION_VARIABLE,
  PRODUCT_NAME,
  PRODUCT_VARIABLE,
  SYSTEM_IDENTITY,
} from './identity.ts'

/** Stable Cordis plugin name. */
export const name = 'product-brand'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/**
 * Register Delta's identity and prompt variables in the mounting context.
 * The identity registration reuses the upstream section name and order, so it
 * replaces that section only in this scope and leaves the capability default intact.
 * @param ctx - context owning the prompt registry.
 */
export function apply(ctx: Context): void {
  ctx.systemPrompt.variable(PRODUCT_VARIABLE, () => PRODUCT_NAME)
  ctx.systemPrompt.variable(INTRODUCTION_VARIABLE, () => AGENT_INTRODUCTION.en)
  ctx.systemPrompt.section({
    name: 'harness:identity',
    order: ctx.systemPrompt.getSectionOrder('HARNESS_IDENTITY'),
    text: SYSTEM_IDENTITY,
  })
}
