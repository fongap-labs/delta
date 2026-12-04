/** Shared agent-loop scheduler defaults.
 * @module dsh-agent-loop/constants
 */

/** Default maximum in-flight parallel-safe calls per agent step. */
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10

/** Stop a turn before executing a third identical model-requested tool batch. */
export const MAX_REPEATED_TOOL_CALL_BATCHES = 3
