/**
 * Report the current DSH upgrade state without conflating a locked or
 * candidate version with the runtime that is actually built.
 *
 * State sources:
 * - production lock: engine/lock.json
 * - actual runtime: built Delta CLI `--version` (manifest fallback is labelled)
 * - upstream releases and candidate/validation PR evidence: GitHub API (gh)
 * - last merged lock change: git history
 *
 * Usage:
 *   node scripts/acceptance/dsh-upgrade-status.mjs [--json] [--assert-runtime-version]
 *   node scripts/acceptance/dsh-upgrade-status.mjs --self-test
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const CLI_PATH = join(ROOT, 'apps', 'cli', 'lib', 'bin.js')
const CLI_MANIFEST = join(ROOT, 'apps', 'cli', 'package.json')
const ROOT_MANIFEST = join(ROOT, 'package.json')
const REVIEW_PATH = join(ROOT, 'scripts', 'acceptance', 'upstream-source-review.json')
const TARGET_REPO = 'fongap-labs/delta'
const UPSTREAM_REPO = 'deepseek-ai/deepseek-harness'

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
}

function run(command, args, timeout = 30_000) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  })
  return { ok: result.status === 0, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim() }
}

function ghJson(args) {
  const result = run('gh', ['api', ...args])
  if (!result.ok) return { value: null, error: result.stderr.split(/\r?\n/u).find(Boolean) ?? 'gh api failed' }
  try {
    return { value: JSON.parse(result.stdout), error: null }
  } catch {
    return { value: null, error: 'gh api returned invalid JSON' }
  }
}

function ghPrList() {
  const result = run('gh', [
    'pr', 'list', '--repo', TARGET_REPO, '--state', 'open', '--limit', '100',
    '--json', 'number,title,headRefName,headRefOid,baseRefName,createdAt',
  ])
  if (!result.ok) return { value: null, error: result.stderr.split(/\r?\n/u).find(Boolean) ?? 'gh pr list failed' }
  try {
    return { value: JSON.parse(result.stdout), error: null }
  } catch {
    return { value: null, error: 'gh pr list returned invalid JSON' }
  }
}

function ghValidationRuns() {
  const result = run('gh', [
    'run', 'list', '--repo', TARGET_REPO, '--workflow', 'dsh-upstream-validation.yml',
    '--limit', '30', '--json', 'databaseId,displayTitle,conclusion,status,headSha,createdAt,event',
  ])
  if (!result.ok) return { value: null, error: result.stderr.split(/\r?\n/u).find(Boolean) ?? 'gh run list failed' }
  try {
    return { value: JSON.parse(result.stdout), error: null }
  } catch {
    return { value: null, error: 'gh run list returned invalid JSON' }
  }
}

/** SemVer ordering sufficient for release tag classification. */
export function compareVersions(left, right) {
  const parse = version => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u.exec(version)
    if (match === null) return null
    return {
      core: [Number(match[1]), Number(match[2]), Number(match[3])],
      prerelease: match[4] === undefined ? [] : match[4].split('.'),
    }
  }
  const a = parse(left)
  const b = parse(right)
  if (a === null || b === null) return 0
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    if (a.prerelease.length === b.prerelease.length) return 0
    return a.prerelease.length === 0 ? 1 : -1
  }
  for (let index = 0; index < Math.min(a.prerelease.length, b.prerelease.length); index += 1) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === y) continue
    const xn = /^\d+$/u.test(x)
    const yn = /^\d+$/u.test(y)
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length < b.prerelease.length ? -1 : 1
}

export function classifyReleases(releases) {
  const stable = []
  const prerelease = []
  for (const release of Array.isArray(releases) ? releases : []) {
    if (release === null || typeof release !== 'object' || release.draft === true) continue
    const tag = typeof release.tag_name === 'string' ? release.tag_name : ''
    if (!tag.startsWith('dsh-v')) continue
    const version = tag.slice('dsh-v'.length)
    const item = {
      tag,
      version,
      commit_sha: typeof release.target_commitish === 'string' && /^[0-9a-f]{40}$/u.test(release.target_commitish)
        ? release.target_commitish
        : null,
      published_at: typeof release.published_at === 'string' ? release.published_at : null,
      prerelease: release.prerelease === true,
    }
    if (item.prerelease) prerelease.push(item)
    else stable.push(item)
  }
  const byVersion = (left, right) => compareVersions(right.version, left.version)
  stable.sort(byVersion)
  prerelease.sort(byVersion)
  return { latest_stable: stable[0] ?? null, latest_prerelease: prerelease[0] ?? null }
}

function parseValidationTiers(runs, version) {
  const prefix = `DSH ${version} `
  const tiers = {}
  for (const tier of ['L1', 'L2', 'L3']) {
    const matching = (Array.isArray(runs) ? runs : [])
      .filter(run => typeof run?.displayTitle === 'string' && run.displayTitle.startsWith(`${prefix}${tier} `))
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    const latest = matching.find(run =>
      run.status === 'completed' || (typeof run.conclusion === 'string' && run.conclusion.length > 0)) ?? matching[0]
    tiers[tier] = latest === undefined ? null : {
      run_id: latest.databaseId ?? null,
      status: latest.status ?? null,
      conclusion: latest.conclusion ?? null,
      created_at: latest.createdAt ?? null,
      title: latest.displayTitle,
    }
  }
  return tiers
}

export function deriveBlockers(state) {
  const blockers = []
  const lock = state.production_lock
  const runtime = state.actual_runtime
  if (lock?.version === undefined || lock?.version === null) {
    blockers.push({ code: 'PRODUCTION_LOCK_VERSION_MISSING', detail: 'engine/lock.json has no engine.version.' })
  } else if (runtime?.version !== lock.version) {
    blockers.push({
      code: 'LOCK_RUNTIME_VERSION_MISMATCH',
      detail: `production lock is ${lock.version}, actual runtime is ${runtime?.version ?? 'unknown'}.`,
    })
  }
  if (runtime?.source !== 'cli --version') {
    blockers.push({
      code: 'RUNTIME_VERSION_NOT_MEASURED',
      detail: runtime?.detail ?? 'built CLI --version was not available.',
    })
  }
  if (state.errors?.upstream !== null && state.errors?.upstream !== undefined) {
    blockers.push({ code: 'UPSTREAM_RELEASE_QUERY_FAILED', detail: state.errors.upstream })
  }
  if (state.errors?.candidates !== null && state.errors?.candidates !== undefined) {
    blockers.push({ code: 'CANDIDATE_QUERY_FAILED', detail: state.errors.candidates })
  }
  if (state.errors?.validation !== null && state.errors?.validation !== undefined) {
    blockers.push({ code: 'VALIDATION_QUERY_FAILED', detail: state.errors.validation })
  }
  if (state.candidate?.state === 'active') {
    blockers.push({
      code: 'ACTIVE_CANDIDATE_NOT_MERGED',
      detail: `Candidate PR #${String(state.candidate.pr_number)} (${String(state.candidate.version ?? state.candidate.head_ref)}) is still open.`,
    })
  }
  if (state.production_lock?.version !== undefined && state.production_lock?.version !== null && state.errors?.validation === null) {
    const tiers = state.latest_validation?.tiers_by_tier ?? {}
    for (const tier of ['L1', 'L2', 'L3']) {
      const run = tiers[tier]
      if (run === null || run === undefined) {
        blockers.push({
          code: `VALIDATION_${tier}_MISSING`,
          detail: `No DSH ${state.production_lock.version} ${tier} validation workflow run was found.`,
        })
      } else if (run.conclusion !== 'success') {
        blockers.push({
          code: `VALIDATION_${tier}_NOT_PASSED`,
          detail: `Latest DSH ${state.production_lock.version} ${tier} run ${String(run.run_id)} finished ${String(run.conclusion ?? run.status)}.`,
        })
      }
    }
  }
  return blockers
}

function actualRuntime() {
  const manifestVersion = readJson(CLI_MANIFEST).version
  if (existsSync(CLI_PATH)) {
    const measured = run(process.execPath, [CLI_PATH, '--version'], 120_000)
    if (measured.ok && measured.stdout !== '') {
      return {
        version: measured.stdout,
        source: 'cli --version',
        manifest_version: manifestVersion,
        built_cli: 'apps/cli/lib/bin.js',
        detail: `Measured ${measured.stdout} from the built CLI.`,
      }
    }
    return {
      version: manifestVersion,
      source: 'manifest-fallback',
      manifest_version: manifestVersion,
      built_cli: 'apps/cli/lib/bin.js',
      detail: `Built CLI --version failed; using apps/cli/package.json (${manifestVersion}).`,
    }
  }
  return {
    version: manifestVersion,
    source: 'manifest-fallback',
    manifest_version: manifestVersion,
    built_cli: null,
    detail: 'Built CLI is absent; using apps/cli/package.json instead of a measured runtime.',
  }
}

function gitLockHistory() {
  const log = run('git', [
    'log', '-1', '--format=%H%n%cI%n%s', '--', 'engine/lock.json', 'apps/cli/package.json', 'packages/boot/app-boot/package.json',
  ])
  if (!log.ok || log.stdout === '') return { commit_sha: null, committed_at: null, subject: null }
  const [commit_sha, committed_at, ...subject] = log.stdout.split(/\r?\n/u)
  return { commit_sha, committed_at, subject: subject.join(' ') }
}

export function buildState(raw) {
  const lock = raw.lock
  const releases = classifyReleases(raw.releases)
  const active = Array.isArray(raw.pulls)
    ? raw.pulls.find(pr => typeof pr?.headRefName === 'string' && pr.headRefName.startsWith('automation/dsh-upgrade-'))
    : undefined
  const candidateVersion = active === undefined
    ? null
    : /^automation\/dsh-upgrade-(.+)-([0-9a-f]{12})$/u.exec(active.headRefName)?.[1] ?? null
  const tiers = parseValidationTiers(raw.runs, lock.engine.version)
  const latestRun = [...(Array.isArray(raw.runs) ? raw.runs : [])]
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0] ?? null
  const reviewed = raw.review?.candidate === undefined ? null : {
    tag: raw.review.candidate.tag ?? null,
    version: raw.review.candidate.version ?? null,
    commit_sha: raw.review.candidate.commit ?? null,
  }
  const state = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    upstream: {
      repository: UPSTREAM_REPO,
      latest_stable: releases.latest_stable,
      latest_prerelease: releases.latest_prerelease,
    },
    candidate: active === undefined
      ? { state: 'none', pr_number: null, version: null, head_ref: null, head_sha: null }
      : {
        state: 'active',
        pr_number: active.number ?? null,
        version: candidateVersion,
        head_ref: active.headRefName,
        head_sha: active.headRefOid ?? null,
        title: active.title ?? null,
        created_at: active.createdAt ?? null,
      },
    production_lock: {
      version: lock.engine.version ?? null,
      tag: lock.engine.ref ?? null,
      commit_sha: lock.engine.commit ?? null,
      selected_at: lock.engine.selected_at ?? null,
      repository: lock.engine.repository ?? null,
      path: 'engine/lock.json',
    },
    actual_runtime: raw.runtime,
    reviewed_candidate: reviewed,
    latest_validation: {
      latest_run: latestRun === null ? null : {
        run_id: latestRun.databaseId ?? null,
        title: latestRun.displayTitle ?? null,
        status: latestRun.status ?? null,
        conclusion: latestRun.conclusion ?? null,
        head_sha: latestRun.headSha ?? null,
        created_at: latestRun.createdAt ?? null,
      },
      tiers_by_tier: tiers,
    },
    upgrade_blockers: [],
    last_successful_upgrade_at: raw.lockHistory.committed_at,
    last_successful_upgrade_commit: raw.lockHistory.commit_sha,
    last_successful_upgrade_subject: raw.lockHistory.subject,
    errors: raw.errors,
    evidence_boundary: 'GitHub workflow runs prove CI execution, not the post-merge running desktop process unless the actual runtime version matches the production lock.',
  }
  state.upgrade_blockers = deriveBlockers(state)
  return state
}

function selfTest() {
  const lock = { schema_version: 1, engine: { repository: 'https://github.com/deepseek-ai/deepseek-harness', version: '0.3.0-rc.5', ref: 'dsh-v0.3.0-rc.5', commit: 'a'.repeat(40) } }
  const runs = [
    { databaseId: 1, displayTitle: 'DSH 0.3.0-rc.5 L1 PR #487 base-aa head-bb', conclusion: 'success', status: 'completed', createdAt: '2026-12-23T13:54:35Z' },
    { databaseId: 2, displayTitle: 'DSH 0.3.0-rc.5 L2 PR #487 base-aa head-bb', conclusion: 'success', status: 'completed', createdAt: '2026-12-23T14:54:35Z' },
    { databaseId: 3, displayTitle: 'DSH 0.3.0-rc.5 L3 PR #487 base-aa head-bb', conclusion: 'success', status: 'completed', createdAt: '2026-12-23T15:54:35Z' },
  ]
  const state = buildState({
    lock,
    releases: [
      { tag_name: 'dsh-v0.3.0-rc.4', prerelease: true, published_at: '2026-12-17T11:51:53Z', target_commitish: 'master' },
      { tag_name: 'dsh-v0.3.0-rc.5', prerelease: true, published_at: '2026-12-23T08:32:45Z', target_commitish: 'master' },
    ],
    pulls: [],
    runs,
    review: { candidate: { tag: 'dsh-v0.3.0-rc.5', version: '0.3.0-rc.5', commit: 'a'.repeat(40) } },
    runtime: { version: '0.3.0-rc.5', source: 'cli --version', manifest_version: '0.3.0-rc.5', detail: 'measured' },
    lockHistory: { commit_sha: 'b'.repeat(40), committed_at: '2026-12-23T00:00:00Z', subject: 'lock' },
    errors: { upstream: null, candidates: null, validation: null },
  })
  if (state.upstream.latest_prerelease?.tag !== 'dsh-v0.3.0-rc.5') throw new Error('latest prerelease was not distinguished')
  if (state.upstream.latest_stable !== null) throw new Error('prerelease was misreported as stable')
  if (state.production_lock.version !== state.actual_runtime.version) throw new Error('runtime version missing')
  if (state.upgrade_blockers.length !== 0) throw new Error(`unexpected blockers: ${JSON.stringify(state.upgrade_blockers)}`)
  const mismatch = buildState({
    lock,
    releases: [],
    pulls: [],
    runs: [],
    review: null,
    runtime: { version: '0.2.3-alpha.2', source: 'cli --version', manifest_version: '0.2.3-alpha.2', detail: 'measured' },
    lockHistory: { commit_sha: null, committed_at: null, subject: null },
    errors: { upstream: null, candidates: null, validation: null },
  })
  if (!mismatch.upgrade_blockers.some(blocker => blocker.code === 'LOCK_RUNTIME_VERSION_MISMATCH')) {
    throw new Error('runtime mismatch was not reported')
  }
  if (!mismatch.upgrade_blockers.some(blocker => blocker.code === 'VALIDATION_L1_MISSING')) {
    throw new Error('missing validation tier was not reported')
  }
  console.log('dsh-upgrade-status: self-test passed')
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--self-test')) {
    selfTest()
    return 0
  }
  const releases = ghJson([`repos/${UPSTREAM_REPO}/releases?per_page=100`])
  const pulls = ghPrList()
  const runsResult = ghValidationRuns()
  const raw = {
    lock: readJson(LOCK_PATH),
    releases: releases.value ?? [],
    pulls: pulls.value ?? [],
    runs: runsResult.value ?? [],
    review: existsSync(REVIEW_PATH) ? readJson(REVIEW_PATH) : null,
    runtime: actualRuntime(),
    lockHistory: gitLockHistory(),
    errors: {
      upstream: releases.error,
      candidates: pulls.error,
      validation: runsResult.error,
    },
  }
  const state = buildState(raw)
  console.log(JSON.stringify(state, null, 2))
  if (args.includes('--assert-runtime-version')) {
    if (state.actual_runtime.version !== state.production_lock.version || state.actual_runtime.source !== 'cli --version') {
      console.error(`dsh-upgrade-status: actual runtime ${String(state.actual_runtime.version)} does not match production lock ${String(state.production_lock.version)}`)
      return 1
    }
  }
  if (args.includes('--assert-validation')) {
    const version = state.production_lock.version
    const tiers = state.latest_validation.tiers_by_tier
    const missing = ['L1', 'L2', 'L3'].filter(tier => tiers[tier]?.conclusion !== 'success')
    if (state.actual_runtime.version !== version || state.actual_runtime.source !== 'cli --version' || missing.length > 0) {
      console.error(`dsh-upgrade-status: validation not complete for ${String(version)}: runtime=${String(state.actual_runtime.version)} missing_or_failed_tiers=${missing.join(',') || 'none'}`)
      return 1
    }
  }
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = await main()
  } catch (error) {
    console.error(`dsh-upgrade-status: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
