/**
 * P8 network and permission boundary matrix.
 *
 * A thin acceptance over existing checks instead of a second audit:
 * 1. the repository autonomy/privacy gate (scripts/verify-delta-autonomy.ts);
 * 2. the packaging update-feed guard and the absence of an update feed in the
 *    portable App;
 * 3. a source-level host allowlist for Delta-owned code: telemetry, analytics
 *    and crash-reporting hosts must not appear; the model service and local
 *    loopback do not need to be listed because only forbidden hosts fail.
 *
 * A real per-process connection audit during a running turn is a later slice;
 * this matrix records the static and packaging boundaries it proves today.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]

const FORBIDDEN_HOSTS = [
  'sentry.io', 'google-analytics', 'googletagmanager', 'statsig', 'amplitude.com', 'datadog',
  'segment.io', 'mixpanel', 'posthog', 'bugsnag', 'newrelic', 'fullstory', 'heap.io',
]
const OWNED_SOURCE = ['packages/delta', 'apps/cli/src', 'apps/desktop/src']

const results = []
function record(id, ok, detail) {
  results.push({ id, ok })
  console.log(`network-boundary: ${id} ${ok ? 'passed' : 'FAILED'}: ${detail}`)
}

// 1. Existing autonomy/privacy gate.
const autonomy = spawnSync(process.execPath,
  [join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/verify-delta-autonomy.ts'],
  { cwd: REPO_ROOT, encoding: 'utf8', timeout: 600_000 })
record('autonomy', autonomy.status === 0,
  autonomy.status === 0 ? 'no product-autonomy violations' : (autonomy.stderr ?? autonomy.stdout ?? '').slice(-800))

// 2. Packaging update-feed guard.
const portableScript = readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'scripts', 'package-delta-portable.mjs'), 'utf8')
const guardPresent = portableScript.includes('automatic update feed must not be embedded')
const appUpdateFeed = existsSync(join(APP, 'resources', 'app-update.yml'))
const appExists = existsSync(join(APP, 'Delta.exe'))
if (!guardPresent) record('update-feed', false, 'the packaging script no longer rejects an embedded update feed')
else if (appExists && appUpdateFeed) record('update-feed', false, `an update feed is embedded in ${APP}`)
else record('update-feed', true, appExists ? 'no update feed in the portable App; the guard is present' : 'the guard is present (portable App not built)')

// 3. Source host allowlist for Delta-owned code.
const hits = []
const walk = path => {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'lib') continue
    const full = join(path, entry.name)
    if (entry.isDirectory()) { walk(full); continue }
    if (!/\.(?:ts|tsx|mts|cts|mjs|json|yml|yaml)$/u.test(entry.name)) continue
    const text = readFileSync(full, 'utf8').toLowerCase()
    for (const host of FORBIDDEN_HOSTS) {
      if (text.includes(host)) hits.push(`${full.slice(REPO_ROOT.length)}: ${host}`)
    }
  }
}
for (const area of OWNED_SOURCE) {
  const dir = join(REPO_ROOT, area)
  if (existsSync(dir)) walk(dir)
}
record('host-allowlist', hits.length === 0,
  hits.length === 0 ? `no telemetry, analytics or crash-reporting host in ${OWNED_SOURCE.join(', ')}` : hits.join('\n'))

console.log(`network-boundary: ${results.filter(result => result.ok).length}/${results.length} boundaries passed (runtime connection audit remains a later slice)`)
if (results.some(result => !result.ok)) process.exitCode = 1
