import { createHash } from 'node:crypto'
import type { ToolCallBlock } from '@deepseek-ai/dsh-llm'
import { MAX_REPEATED_TOOL_CALL_BATCHES } from './constants.ts'

const MAX_TRACKED_BATCHES = 64

/** A repeated tool batch detected before its next duplicate execution. */
interface RepeatedToolCallBatch {
  readonly count: number
  readonly toolNames: readonly string[]
}

function canonicalJson(value: unknown): string | undefined {
  if (value === null) return 'null'
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : undefined
  if (Array.isArray(value)) {
    const entries = value.map(canonicalJson)
    return entries.some(entry => entry === undefined) ? undefined : `[${entries.join(',')}]`
  }
  if (typeof value !== 'object') return undefined
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return undefined
  const entries = Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  const fields: string[] = []
  for (const [key, entry] of entries) {
    const normalized = canonicalJson(entry)
    if (normalized === undefined) return undefined
    fields.push(`${JSON.stringify(key)}:${normalized}`)
  }
  return `{${fields.join(',')}}`
}

function canonicalArguments(raw: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (invalidJson) {
    // Invalid model JSON is still fingerprinted exactly; tool validation owns its error.
    void invalidJson
  }
  return canonicalJson(parsed) ?? JSON.stringify(raw)
}

function fingerprint(calls: readonly ToolCallBlock[]): string {
  const batch = calls
    .map(call => JSON.stringify([call.name, canonicalArguments(call.arguments)]))
  return createHash('sha256').update(JSON.stringify(batch)).digest('hex')
}

/** Track bounded per-turn tool batches without retaining model arguments. */
export class RepeatedToolCallBatchGuard {
  private readonly counts = new Map<string, number>()

  /** Reject a batch before dispatch when the turn has already requested it twice. */
  observe(calls: readonly ToolCallBlock[]): void {
    const key = fingerprint(calls)
    const count = (this.counts.get(key) ?? 0) + 1
    this.counts.delete(key)
    this.counts.set(key, count)
    if (this.counts.size > MAX_TRACKED_BATCHES) {
      const oldest = this.counts.keys().next().value
      if (oldest !== undefined) this.counts.delete(oldest)
    }
    const repeated = {
      count,
      toolNames: [...new Set(calls.map(call => call.name))].sort(),
    }
    if (count >= MAX_REPEATED_TOOL_CALL_BATCHES) throw new AgentLoopDetectedError(repeated)
  }
}

/** A turn tried the same tool-call batch enough times to stop safely. */
export class AgentLoopDetectedError extends Error {
  readonly code = 'AGENT_LOOP_DETECTED'

  constructor(repeated: RepeatedToolCallBatch) {
    super(
      `agent loop detected ${repeated.count} identical tool-call batches: ${repeated.toolNames.join(', ')}`,
    )
    this.name = 'AgentLoopDetectedError'
  }
}
