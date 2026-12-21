import { apply, createComputerProvider as createProvider, validateComputerAction as validate } from './index.mjs'
import type { ComputerActionInput, ComputerActionResult, ComputerProviderOptions } from './provider.d.mts'

export { apply }
export type { ComputerActionInput, ComputerActionResult, ComputerProviderOptions }

/** Typed surface of one created desktop provider. */
export interface ComputerProvider {
  /**
   * Run one approved desktop action.
   * @param value - untrusted action input.
   * @param exec - caller identity, call id, and cancellation.
   * @returns the action result, including a fresh screenshot id after observation.
   */
  execute(
    value: unknown,
    exec: { agent?: { session: { id: string } }; callId?: string; signal: AbortSignal },
  ): Promise<ComputerActionResult>
  /** Abort pending work and release the provider. */
  dispose(): Promise<void>
}

/**
 * Validate one untrusted desktop action.
 * @param value - untrusted action input.
 * @returns the frozen validated action.
 */
export function validateComputerAction(value: unknown): ComputerActionInput {
  return validate(value)
}

/**
 * Create the Windows desktop provider over the host services.
 * @param options - attachment, approval, and optional native runner.
 * @returns the executor and disposer.
 */
export function createComputerProvider(options: ComputerProviderOptions): ComputerProvider {
  return createProvider(options) as ComputerProvider
}
