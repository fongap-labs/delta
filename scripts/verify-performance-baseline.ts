/**
 * Performance Gate: compare a candidate runtime against the frozen product baseline.
 *
 * The threshold is fixed before a candidate is measured: a maximum 10% P95
 * regression against `delta-baseline.json`, with 100 cold-start samples so a
 * single OS hiccup cannot dominate the P95 estimator. A missing baseline value
 * fails the gate instead of silently passing.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const MAXIMUM_REGRESSION = 0.10
// 100 cold starts keep P95 away from the sample maximum; the contract requires
// at least 30 and the 10% threshold is unchanged.
const COLD_START_RUNS = 100

/** One metric's baseline P95 and the candidate's measured P95. */
export interface MetricComparison {
  readonly name: string
  readonly baselineP95Ms: number
  readonly candidateP95Ms: number
  readonly regression: number
  readonly passed: boolean
}

/**
 * Compare one metric against its frozen baseline.
 * @param name - stable metric name used in diagnostics
 * @param baselineP95Ms - frozen baseline P95
 * @param candidateP95Ms - measured candidate P95
 * @param maximumRegression - allowed relative regression, fixed at 0.10
 * @returns the comparison with its pass decision
 */
export function compareMetric(
  name: string,
  baselineP95Ms: number,
  candidateP95Ms: number,
  maximumRegression = MAXIMUM_REGRESSION,
): MetricComparison {
  if (!Number.isFinite(baselineP95Ms) || baselineP95Ms <= 0) {
    throw new Error(`performance baseline for ${name} is not measured`)
  }
  const regression = (candidateP95Ms - baselineP95Ms) / baselineP95Ms
  return { name, baselineP95Ms, candidateP95Ms, regression, passed: regression <= maximumRegression }
}

interface BenchmarkSample {
  readonly coldStart: { readonly p95Ms: number }
  readonly toolDispatch: { readonly p95Ms: number }
  readonly sessionGrowth: { readonly events: number; readonly heapGrowthMb: number }
}

/** Run the product-runtime benchmark once and parse its JSON report. */
function runBenchmark(): BenchmarkSample {
  const run = spawnSync(process.execPath, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), 'scripts/benchmark-product-runtime.ts'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 600_000,
    env: { ...process.env, DELTA_BENCH_COLD_START_RUNS: String(COLD_START_RUNS) },
  })
  if (run.status !== 0) throw new Error(`benchmark failed (${String(run.status)}): ${run.stderr}`)
  const value = JSON.parse(run.stdout.trim()) as BenchmarkSample
  return value
}

function main(): void {
  const baseline = JSON.parse(readFileSync(resolve(root, 'delta-baseline.json'), 'utf8')) as {
    metrics: Record<string, number | null>
  }
  const { cold_start_p95_ms: coldBaseline, local_tool_dispatch_p95_ms: dispatchBaseline } = baseline.metrics
  if (typeof coldBaseline !== 'number' || typeof dispatchBaseline !== 'number') {
    throw new Error('delta-baseline.json lacks measured P95 values; record a real baseline first')
  }
  const sample = runBenchmark()
  const comparisons = [
    compareMetric('cold_start', coldBaseline, sample.coldStart.p95Ms),
    compareMetric('tool_dispatch', dispatchBaseline, sample.toolDispatch.p95Ms),
  ]
  for (const comparison of comparisons) {
    const percent = (comparison.regression * 100).toFixed(1)
    console.log(`${comparison.name}: baseline P95 ${comparison.baselineP95Ms}ms -> candidate ${comparison.candidateP95Ms.toFixed(2)}ms (${percent}%) ${comparison.passed ? 'PASS' : 'FAIL'}`)
  }
  console.log(`session growth (${sample.sessionGrowth.events} events): heap ${sample.sessionGrowth.heapGrowthMb.toFixed(2)}MB`)
  const failed = comparisons.filter(comparison => !comparison.passed)
  if (failed.length > 0) {
    console.error(`performance-gate: ${failed.map(comparison => comparison.name).join(', ')} regressed beyond ${String(MAXIMUM_REGRESSION * 100)}%`)
    process.exit(1)
  }
  console.log('performance-gate: no applicable P95 regressed beyond 10% of the frozen baseline.')
}

main()
