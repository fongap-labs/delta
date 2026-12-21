import { apply, createBrowserProvider as createProvider, validateBrowserAction as validate } from './index.mjs'
import type { BrowserActionInput, BrowserActionResult, BrowserProviderOptions } from './provider.d.mts'

export { apply }
export type { BrowserActionInput, BrowserActionResult, BrowserProviderOptions }

/** Typed surface of one created browser provider. */
export interface BrowserProvider {
  /**
   * Run one approved browser action.
   * @param value - untrusted action input.
   * @param exec - caller identity, call id, and cancellation.
   * @returns the action result, including page text and optional screenshot.
   */
  execute(
    value: unknown,
    exec: { agent?: { session: { id: string } }; callId?: string; signal: AbortSignal },
  ): Promise<BrowserActionResult>
  /** Abort pending work and release the provider. */
  dispose(): Promise<void>
}

/**
 * Validate one untrusted browser action.
 * @param value - untrusted action input.
 * @returns the frozen validated action.
 */
export function validateBrowserAction(value: unknown): BrowserActionInput {
  return validate(value)
}

/**
 * Create the Delta browser provider over the host services.
 * @param options - workspace root, attachments, approval, and optional browser transport.
 * @returns the executor and disposer.
 */
export function createBrowserProvider(options: BrowserProviderOptions): BrowserProvider {
  return createProvider(options)
}
