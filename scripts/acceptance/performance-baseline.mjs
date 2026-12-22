/**
 * R-A14 performance baseline and post-migration comparison.
 *
 * Repeated measurements of the portable App CLI startup, reported as every
 * sample plus median and spread. When performance-baseline.json exists the
 * run is compared with it: a median more than 10% above the baseline is a
 * regression and exits non-zero. Same hardware and runtime are assumed; the
 * baseline file records only the summary, so the comparison is a guard rail,
 * not a statistical claim.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const BASELINE_PATH = join(REPO_ROOT, 'scripts', 'acceptance', 'performance-baseline.json')
const REGRESSION_RATIO = 1.1
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]
const CLI = join(APP, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
const SAMPLES = 5

if (!existsSync(join(APP, 'Delta.exe'))) {
  console.error(`performance-baseline: portable App not found at ${APP}; run pnpm run package:desktop:portable or pass --app`)
  process.exit(1)
}

const durations = []
for (let index = 0; index < SAMPLES; index += 1) {
  const started = performance.now()
  const result = spawnSync(join(APP, 'Delta.exe'), ['--expose-internals', CLI, '--version'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true, timeout: 120_000,
  })
  if (result.status !== 0) throw new Error(`CLI startup failed (${String(result.status)}): ${(result.stderr ?? '').slice(-500)}`)
  durations.push(Math.round(performance.now() - started))
}

const sorted = [...durations].sort((one, other) => one - other)
const median = sorted[Math.floor(sorted.length / 2)]
const spread = sorted[sorted.length - 1] - sorted[0]
const report = {
  metric: 'portable CLI --version wall time (ms)',
  samples: durations,
  runs: durations.length,
  median,
  minimum: sorted[0],
  maximum: sorted[sorted.length - 1],
  spread,
}
if (existsSync(BASELINE_PATH)) {
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  const delta = median - baseline.median
  report.baseline = { median: baseline.median, spread: baseline.spread }
  report.deltaMedian = delta
  report.deltaPercent = baseline.median === 0 ? null : Math.round((delta / baseline.median) * 1000) / 10
  report.verdict = median > baseline.median * REGRESSION_RATIO ? 'regressed' : 'within tolerance'
}
console.log(`performance-baseline: ${JSON.stringify(report)}`)
if (report.verdict === 'regressed') process.exitCode = 1
