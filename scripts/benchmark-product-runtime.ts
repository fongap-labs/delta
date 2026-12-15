/** Lightweight, repeatable product-runtime measurements: cold start, dispatch latency, session growth. */
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, type SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'

const root = resolve(import.meta.dirname, '..')
const CLI_ENTRY = resolve(root, 'apps/cli/lib/bin.js')
// Sample counts are configurable because the P95 estimator of a 30-sample set
// is effectively the second-largest value: one OS hiccup would dominate it.
// The contract requires at least 30 cold-start measurements.
const COLD_START_RUNS = Number(process.env.DELTA_BENCH_COLD_START_RUNS ?? '30')
const DISPATCH_RUNS = Number(process.env.DELTA_BENCH_DISPATCH_RUNS ?? '50')
const SESSION_EVENTS = 2000

/** Median and P95 of one measured sample set. */
function summarize(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right)
  return {
    medianMs: Number(sorted[Math.floor(sorted.length / 2)]?.toFixed(2)),
    p95Ms: Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]?.toFixed(2)),
  }
}

/** Spawn the shipped CLI entry with --version and measure wall-clock cold start. */
function measureColdStart(): number[] {
  return Array.from({ length: COLD_START_RUNS }, () => {
    const start = performance.now()
    const result = spawnSync(process.execPath, [CLI_ENTRY, '--version'], {
      cwd: root, encoding: 'utf8', stdio: 'pipe', timeout: 30_000,
    })
    if (result.status !== 0) throw new Error(`CLI cold start failed: ${result.stderr}`)
    return performance.now() - start
  })
}

/** Measure repeated deterministic tool dispatch through the real tool runtime. */
async function measureDispatch(): Promise<number[]> {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.tools.register(defineTool({
    name: 'benchmark_echo',
    description: 'deterministic dispatch fixture',
    parameters: { text: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args) { return String(args.text ?? '') },
  }))
  const samples: number[] = []
  for (let index = 0; index < DISPATCH_RUNS; index += 1) {
    const start = performance.now()
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>(`benchmark-${index}`),
      name: 'benchmark_echo',
      arguments: { text: `sample-${index}` },
    })
    if (result.isError) throw new Error(`tool dispatch failed: ${result.error?.message ?? 'unknown'}`)
    samples.push(performance.now() - start)
  }
  await ctx.fiber.dispose()
  return samples
}

/** Measure heap growth while appending a long deterministic session history. */
function measureSessionGrowth() {
  const before = process.memoryUsage().heapUsed
  const session = Session.create(brandString<SessionId>('benchmark-session'))
  for (let turn = 1; turn <= SESSION_EVENTS; turn += 1) {
    session.append('turn/start', { turn })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const after = process.memoryUsage().heapUsed
  return {
    events: session.snapshotEvents().length,
    heapGrowthMb: Number(((after - before) / 1024 / 1024).toFixed(2)),
  }
}

async function main(): Promise<void> {
  const coldStart = summarize(measureColdStart())
  const dispatch = summarize(await measureDispatch())
  const session = measureSessionGrowth()
  console.log(JSON.stringify({
    schema_version: 1,
    environment: `${process.platform}-${process.arch} node-${process.version}`,
    coldStart: { runs: COLD_START_RUNS, ...coldStart },
    toolDispatch: { runs: DISPATCH_RUNS, ...dispatch },
    sessionGrowth: { ...session },
  }, null, 2))
}

await main()
