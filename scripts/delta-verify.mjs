/**
 * Delta static verification entrypoint (read-only).
 *
 * Reuses the C4 authoritative rule audit and cut-plan checks, validates the
 * engine lock and forbidden-content boundary, and reports missing product
 * runtime/platform checks explicitly instead of aggregating them as PASS.
 * Without --manifest, the cut-plan check queries registry.npmjs.org; offline runs
 * require --manifest to match the exact package-manifest digest in engine/runtime-inputs.json.
 * --ci additionally requires the running Node version to match the project pin.
 * Usage: node scripts/delta-verify.mjs [--ci] [--manifest <same-version-manifest.json>] [--write <report.json>]
 */
import { readRuntimeInputs } from './runtime-inputs.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const args = process.argv.slice(2)
const valueAfter = flag => {
  const index = args.indexOf(flag)
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : null
}
const manifestPath = valueAfter('--manifest')
if (args.includes('--manifest') && !manifestPath) {
  console.error('--manifest requires a file path')
  process.exit(1)
}
const reportPath = valueAfter('--write')
const checks = {}
const blockingReasons = []

function record(name, status, detail) {
  checks[name] = { status, detail }
  if (status !== 'PASS') blockingReasons.push(`${name}: ${status} (${detail})`)
}

function runJson(script, extraArgs = []) {
  const result = spawnSync('node', [script, ...extraArgs], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 })
  let parsed = null
  try { parsed = JSON.parse(result.stdout) } catch { /* handled below */ }
  return { status: result.status, parsed, stderr: (result.stderr || '').trim().slice(0, 400) }
}

// 1. Engine lock presence and structural integrity.
let lock = null
try { lock = readRuntimeInputs('engine/lock.json') } catch { /* missing or invalid */ }
if (!lock) {
  record('engine.lock', 'FAIL', 'engine lock or runtime inputs missing or invalid')
} else {
  const problems = []
  if (lock.engine?.ref !== `dsh-v${lock.engine?.version}`) problems.push('engine ref/version mismatch')
  if (!/^[0-9a-f]{40}$/.test(lock.engine?.commit ?? '')) problems.push('engine commit is not a full SHA')
  if (!/^sha256:[0-9a-f]{64}$/.test(lock.source?.tarball_integrity ?? '')) problems.push('tarball_integrity invalid')
  if (!/^sha256:[0-9a-f]{64}$/.test(lock.source?.package_manifest_sha256 ?? '')) problems.push('package_manifest_sha256 invalid')
  if (!/^sha256:[0-9a-f]{64}$/.test(lock.source?.install_tree_sha256 ?? '')) problems.push('install_tree_sha256 invalid')
  if (problems.length) record('engine.lock', 'FAIL', problems.join('; '))
  else record('engine.lock', 'PASS', `engine=${lock.engine.ref}@${lock.engine.commit}`)
}

// 2. Authoritative rule integrity audit.
const audit = runJson('evidence/c4/c4-cut-rules-audit.mjs')
record('rules.audit', audit.parsed?.status ?? 'FAIL',
  audit.parsed ? (audit.parsed.problems ?? []).join('; ') || `${audit.parsed.decisions} decisions` : audit.stderr || 'no audit report')

// 3. Official direct dependency cut plan.
const planArgs = manifestPath ? ['--manifest', manifestPath] : []
const plan = runJson('evidence/c4/c4-cut-plan.mjs', planArgs)
const planStatus = plan.parsed?.status ?? 'FAIL'
const planDetail = plan.parsed
  ? (plan.parsed.problems ?? []).join('; ') || `${plan.parsed.direct_dependencies} direct dependencies`
  : plan.stderr || 'no cut-plan report'
record('cut.plan', planStatus, planDetail)

// 4. Forbidden content boundary (tracked files only; no destructive cleaning).
const forbidden = [
  /(^|\/)node_modules\//,
  /(^|\/)dist\//,
  /(^|\/)packages\/experimental\//,
  /\.tgz$/,
  /(^|\/)AGENT_CONTEXT\.md$/,
]
let tracked = []
try { tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean) } catch { /* no index */ }
const violations = tracked.filter(file => forbidden.some(pattern => pattern.test(file)))
record('forbidden.content', violations.length ? 'FAIL' : 'PASS', violations.length ? violations.join(', ') : 'no forbidden tracked content')

// 5. Central contract paths and missing build/test capabilities.
const requiredCentral = [
  '.github/execution-manifest.json',
  '.github/release.manifest.json',
  '.node-version',
  'apps/desktop/package.json',
  'apps/desktop/scripts/build-delta-release.ps1',
  'apps/desktop/scripts/package-delta-portable.mjs',
  'apps/desktop/scripts/verify-delta-release.mjs',
]
const missingCentral = requiredCentral.filter(path => !existsSync(path))
if (!missingCentral.includes('.node-version')) {
  const pin = readFileSync('.node-version', 'utf8').trim()
  const valid = /^\d+\.\d+\.\d+$/.test(pin)
  const mismatch = args.includes('--ci') && pin !== process.versions.node
  record('node.version', !valid || mismatch ? 'FAIL' : 'PASS',
    valid ? `project=${pin} running=${process.versions.node}` : 'invalid .node-version')
}
record('central.contract', missingCentral.length ? 'BLOCKED' : 'PASS',
  missingCentral.length ? `missing declared paths: ${missingCentral.join(', ')}` : 'all declared paths present')

// 6. Real product tests and runtime acceptance (static checks cannot substitute).
const productTestPattern = /\.(test|spec)\.[cm]?[jt]sx?$/
const hasProductTests = tracked.some(file =>
  /^(apps|packages|plugins|tests)\//.test(file) && !/^tests\/snapshots\//.test(file) && productTestPattern.test(file))
record('product.tests', hasProductTests ? 'PASS' : 'BLOCKED',
  hasProductTests ? 'product test suite present' : 'no product test suite in zero-inheritance baseline; runtime/platform acceptance not proven')

if (args.includes('--ci') && hasProductTests) {
  const result = spawnSync(process.execPath, ['--test', 'scripts/dsh-patch-rules.test.mjs'], {
    encoding: 'utf8',
    timeout: 60_000,
  })
  record('runtime.patch_rules', result.status === 0 ? 'PASS' : 'FAIL',
    result.status === 0 ? 'DSH rule and candidate failure tests passed'
      : result.error?.message ?? (result.stderr + result.stdout).trim().slice(-2400))
  const bundleResult = spawnSync(process.execPath, ['scripts/check-dsh-bundle.mjs', '.'], {
    encoding: 'utf8',
    timeout: 60_000,
  })
  record('runtime.dsh_bundle', bundleResult.status === 0 ? 'PASS' : 'FAIL',
    bundleResult.status === 0 ? bundleResult.stdout.trim()
      : bundleResult.error?.message ?? (bundleResult.stderr + bundleResult.stdout).trim().slice(-2400))
}

const order = { PASS: 0, REVIEW_REQUIRED: 1, BLOCKED: 2, FAIL: 3 }
const overallStatus = Object.values(checks)
  .map(item => item.status)
  .reduce((worst, status) => (order[status] ?? 3) > (order[worst] ?? 3) ? status : worst, 'PASS')

let baseline = null
try { baseline = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() } catch { /* detached tree */ }

const report = {
  overall_status: overallStatus,
  baseline,
  checks,
  blocking_reasons: blockingReasons,
  generated_at: new Date().toISOString(),
}
const serialized = `${JSON.stringify(report, null, 2)}\n`
if (reportPath) {
  mkdirSync(dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, serialized, 'utf8')
}
console.log(serialized.trim())
if (overallStatus !== 'PASS') process.exit(1)
