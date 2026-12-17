/** Shared agent-loop scheduler defaults.
 * @module dsh-agent-loop/constants
 */

/** Default maximum in-flight parallel-safe calls per agent step. */
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10

/**
 * Stop a turn before executing a tenth identical model-requested tool batch.
 * The repeat-tool-reminder guard advises at 3, 5, and 8 by default, so the hard
 * backstop must sit above its last default threshold to let the advisory act first.
 */
export const MAX_REPEATED_TOOL_CALL_BATCHES = 9
