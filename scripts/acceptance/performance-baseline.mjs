/**
 * R-A14 performance baseline.
 *
 * Repeated measurements of the portable App CLI startup, reported as every
 * sample plus median and spread. This is a baseline with the same hardware and
 * runtime; the post-migration comparison is the later P8 slice, and no
 * improvement ratio is claimed here.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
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
const report = {
  metric: 'portable CLI --version wall time (ms)',
  samples: durations,
  runs: durations.length,
  median,
  minimum: sorted[0],
  maximum: sorted[sorted.length - 1],
  spread: sorted[sorted.length - 1] - sorted[0],
  note: 'baseline only; the post-migration comparison and memory measurement are later P8 slices',
}
console.log(`performance-baseline: ${JSON.stringify(report)}`)
