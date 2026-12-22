/**
 * P4 release judgment (W1-W7 aggregate gate).
 *
 * Aggregates the Word pilot evidence instead of replacing it:
 * 1. the ledger must hold current passing evidence for every P4/P3 source task
 *    (Word output commit, engine-only, full gate, office boundary, mid-call
 *    revocation, desktop entry, word-pilot aggregate, entry reuse);
 * 2. the portable Word pilot gate must pass W2, W3, W4, W5, W6, W6-slim and
 *    W7 on the packaged build; W1 is proven by the desktop CDP entry (G86) and
 *    W5 mid-call revocation by G85, both asserted in step 1;
 * 3. no gate item may report a failure.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { hasValidPassingEvidence, matchesInput } from '../delta-task-lib.mjs'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]
const GATE = join(REPO_ROOT, 'scripts', 'acceptance', 'word-pilot-gate.mjs')
const REQUIRED_TASKS = ['G80', 'G81', 'G82', 'G83', 'G85', 'G86', 'G88', 'G89']
const REQUIRED_W = ['W2', 'W3', 'W4', 'W5', 'W6', 'W6-slim', 'W7', 'source-unchanged', 'output-valid']
const LEDGER_W1 = ['G86']
const LEDGER_MIDCALL = ['G85']

const git = args => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const headSha = git(['rev-parse', 'HEAD'])
const listing = git(['ls-tree', '-r', 'HEAD'])
const fingerprint = inputs => {
  const lines = listing.split('\n').map(line => line.split('\t'))
    .filter(parts => parts.length === 2 && inputs.some(input => matchesInput(parts[1], input)))
    .map(parts => `${parts[1]}:${parts[0].split(/\s+/)[2]}`).sort()
  return `sha256:${createHash('sha256').update(lines.join('\n')).digest('hex')}`
}
const context = {
  headSha,
  computeInputFingerprint: fingerprint,
  isAncestor: (ancestor, descendant) => {
    try { git(['merge-base', '--is-ancestor', ancestor, descendant]); return true } catch { return false }
  },
  changedFilesSince: sha => git(['diff', '--name-only', `${sha}..HEAD`]).split('\n').filter(Boolean).map(file => file.replace(/\\/g, '/')),
}

const problems = []
const state = JSON.parse(readFileSync(join(REPO_ROOT, 'delta-tasks.json'), 'utf8'))
const byId = new Map(state.tasks.map(task => [task.id, task]))
for (const id of REQUIRED_TASKS) {
  const task = byId.get(id)
  if (task === undefined) { problems.push(`ledger task missing: ${id}`); continue }
  if (task.status !== 'passed') problems.push(`${id} is ${task.status}, expected passed`)
  for (const acceptance of task.acceptance) {
    if (!hasValidPassingEvidence(acceptance, context)) problems.push(`${id}/${acceptance.id} has no current passing evidence`)
  }
}
for (const id of [...LEDGER_W1, ...LEDGER_MIDCALL]) {
  const task = byId.get(id)
  if (task === undefined || task.status !== 'passed') problems.push(`${id} (desktop W1 / mid-call revocation) is not passed`)
}
if (!existsSync(join(APP, 'Delta.exe'))) problems.push(`portable App not found at ${APP}`)
if (!existsSync(join(APP, '..', 'Other', 'VERSION.json'))) problems.push('portable VERSION.json not found')

let gateOutput = ''
if (problems.length === 0) {
  const run = spawnSync(process.execPath, [GATE, '--app', APP], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 1_800_000 })
  gateOutput = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const statuses = new Map()
  for (const line of gateOutput.split('\n')) {
    const match = line.trim().match(/^(\S+) (passed|blocked|failed):/u)
    if (match !== null) statuses.set(match[1], match[2])
  }
  for (const item of REQUIRED_W) {
    if (statuses.get(item) !== 'passed') problems.push(`word-pilot-gate ${item} is ${statuses.get(item) ?? 'missing'}, expected passed`)
  }
  for (const [item, status] of statuses) {
    if (status === 'failed') problems.push(`word-pilot-gate ${item} failed`)
  }
  for (const [item, owner] of [['W1', 'G86'], ['W5-midcall', 'G85']]) {
    if (statuses.get(item) === 'failed') problems.push(`word-pilot-gate ${item} failed`)
    else if (statuses.get(item) !== 'passed') console.log(`p4-release-gate: ${item} is covered by the ledger task ${owner} (passed)`)
  }
  console.log(`p4-release-gate: ${[...statuses.values()].filter(status => status === 'passed').length} gate items passed on ${APP}`)
}

if (problems.length > 0) {
  console.error('p4-release-gate: NOT released:')
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log('p4-release-gate: P4 released: W1-W7 evidence current and the portable Word pilot gate passes')
