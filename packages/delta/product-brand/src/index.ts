/**
 * Delta product identity: the single source for user-facing product names,
 * descriptions, and the lead-agent introduction. The plugin overrides the
 * upstream `harness:identity` prompt section by name, so capability packages
 * keep their default behavior while Delta compositions present Delta.
 * @module @delta/product-brand
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Stable Cordis plugin name. */
export const name = 'product-brand'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/** Public product name. */
export const PRODUCT_NAME = 'Delta'

/** Product description in the first-party interface languages. */
export const PRODUCT_DESCRIPTION = {
  en: 'Delta is a local-first, openly extensible, privacy-controlled general intelligent work platform for multi-model and multi-agent collaboration.',
  zh: 'Delta 是本地优先、开放扩展、隐私受控、支持多模型和多 Agent 协同的通用智能工作平台。',
} as const

/** The primary agent's role in Delta's delegation model. */
export const AGENT_ROLE = 'lead'

/** Lead-agent self-introduction in the first-party interface languages. */
export const AGENT_INTRODUCTION = {
  en: "I am Delta's lead agent. I understand your needs, execute tasks, and coordinate related capabilities to deliver results. I can help you manage files and code, run commands, call plugins and skills, and coordinate multiple agents on complex tasks.",
  zh: '我是 Delta 的主代理（lead），负责理解你的需求、执行任务并协调相关能力完成交付。我可以帮助你管理文件与代码、执行命令、调用插件与技能，以及协调多个代理协同完成复杂任务。',
} as const

/**
 * English agent instruction that replaces the upstream identity line.
 * Agent instructions stay in English; the model still answers in the user's language.
 */
export const SYSTEM_IDENTITY = `You are ${PRODUCT_NAME}'s ${AGENT_ROLE} agent. You understand the user's needs, execute tasks, and coordinate related capabilities to deliver results. You help the user manage files and code, run commands, call plugins and skills, and coordinate multiple agents on complex tasks.`

/**
 * Technical identifiers that remain upstream-shaped for compatibility.
 * Brand changes must never rewrite these in protocols, manifests, or storage.
 */
export const COMPATIBILITY_IDENTIFIERS = {
  /** Internal compatibility command; `delta` remains the standard product command. */
  cliCommand: 'dsh',
  /** Workspace package scope and plugin contract names. */
  packageScope: '@deepseek-ai/dsh',
  /** Delta-owned user-data root environment variable. */
  dataHomeEnvironment: 'DELTA_HOME',
  /** Legacy explicit user-data override kept for existing installations and plugins. */
  legacyHomeEnvironment: 'DSH_HOME',
  /** Bundle/profile manifest field range. */
  engineField: 'engines.dsh',
  /** Client plugin manifest declaration. */
  clientManifestField: 'dsh.client',
  /** Desktop deep-link scheme. */
  protocolScheme: 'dsh',
} as const

/** Prompt variable exposing the product name to deployment personas. */
export const PRODUCT_VARIABLE = 'delta_product'

/** Prompt variable exposing the lead-agent introduction to deployment personas. */
export const INTRODUCTION_VARIABLE = 'delta_agent_introduction'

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
