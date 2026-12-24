/** Execution leases that defer registry and executor teardown. @module */
import { AsyncLocalStorage } from 'node:async_hooks'
import { symbols } from '@deepseek-ai/cordis'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from './contracts.ts'

/** One active use of a registry registration or executor selection. */
export class ExecutionLease {
  private released = false
  private readonly completion = Promise.withResolvers<void>()

  constructor(private readonly gate: ExecutionGate) {}

  release(): void {
    if (this.released) return
    this.released = true
    this.gate.remove(this)
    this.completion.resolve()
  }

  wait(): Promise<void> {
    return this.completion.promise
  }
}

const activeLeases = new AsyncLocalStorage<readonly ExecutionLease[]>()

/**
 * Mark `operation` and its async continuations as holding `lease` so teardown
 * requested by the active call does not wait for itself.
 * @param lease - active lease held by the operation.
 * @param operation - work running under the lease.
 * @returns the operation result.
 */
export function withExecutionLease<T>(lease: ExecutionLease, operation: () => T): T {
  const current = activeLeases.getStore()
  return activeLeases.run(current === undefined ? [lease] : [...current, lease], operation)
}

/** A gate whose closing waits for active leases outside the caller's chain. */
export class ExecutionGate {
  private readonly active = new Set<ExecutionLease>()
  private closing = false

  acquire(): ExecutionLease | undefined {
    if (this.closing) return undefined
    const lease = new ExecutionLease(this)
    this.active.add(lease)
    return lease
  }

  remove(lease: ExecutionLease): void {
    this.active.delete(lease)
  }

  close(): Promise<void> {
    this.closing = true
    const current = activeLeases.getStore()
    const waiting: Promise<void>[] = []
    for (const lease of this.active) {
      if (current?.includes(lease) === true) continue
      waiting.push(lease.wait())
    }
    return waiting.length === 0 ? Promise.resolve() : Promise.all(waiting).then(() => undefined)
  }
}

/** Internal registry lookup used by the shared pipeline. */
export interface ToolsLifecycle {
  acquireExecution(name: string, scope: ScopeKey | undefined, definition: ToolDefinition): ExecutionLease | undefined
}

const lifecycles = new WeakMap<object, ToolsLifecycle>()

export function bindToolsLifecycle(tools: object, lifecycle: ToolsLifecycle): void {
  lifecycles.set(tools, lifecycle)
}

export function toolsLifecycle(tools: object): ToolsLifecycle {
  let current = tools
  for (;;) {
    const lifecycle = lifecycles.get(current)
    if (lifecycle !== undefined) return lifecycle
    const original: unknown = Reflect.get(current, symbols.original)
    if (original === current || typeof original !== 'object' || original === null) break
    current = original
  }
  throw new Error('tool registry lifecycle is unavailable')
}
