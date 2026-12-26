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
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const CLI_PATH = join(ROOT, 'apps', 'cli', 'lib', 'bin.js')
const CLI_MANIFEST = join(ROOT, 'apps', 'cli', 'package.json')
const ROOT_MANIFEST = join(ROOT, 'package.json')
const REVIEW_PATH = join(ROOT, 'scripts', 'acceptance', 'upstream-source-review.json')
const TARGET_REPO = 'fongap-labs/delta'
const TARGET_BRANCH = 'main'
const UPSTREAM_REPO = 'deepseek-ai/deepseek-harness'
const FULL_SHA = /^[0-9a-f]{40}$/u

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
}

function run(command, args, timeout = 30_000) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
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
    'api', `repos/${TARGET_REPO}/actions/workflows/dsh-upstream-validation.yml/runs?branch=custom&event=workflow_dispatch&per_page=100`,
    '--paginate', '--slurp',
  ])
  if (!result.ok) return { value: null, error: result.stderr.split(/\r?\n/u).find(Boolean) ?? 'gh run list failed' }
  try {
    const pages = JSON.parse(result.stdout)
    if (!Array.isArray(pages) || pages.length === 0) return { value: null, error: 'gh api returned invalid workflow run pages' }
    const totalCount = pages[0]?.total_count
    if (!Number.isSafeInteger(totalCount) || totalCount < 0 || totalCount > 1000) {
      return { value: null, error: 'workflow run query is outside the complete audit range' }
    }
    if (pages.some(page => page?.total_count !== totalCount || !Array.isArray(page.workflow_runs))) {
      return { value: null, error: 'gh api returned inconsistent workflow run pages' }
    }
    const runs = pages.flatMap(page => page.workflow_runs)
    if (runs.length !== totalCount) return { value: null, error: 'workflow run pagination did not return every matching run' }
    return { value: runs.map(run => ({
      databaseId: run.id,
      displayTitle: run.display_title,
      conclusion: run.conclusion,
      status: run.status,
      headBranch: run.head_branch,
      headSha: run.head_sha,
      createdAt: run.created_at,
      event: run.event,
    })), error: null }
  } catch {
    return { value: null, error: 'gh api returned invalid workflow run JSON' }
  }
}

function validationTierFromTitle(title, version) {
  if (typeof title !== 'string') return null
  const prefix = `DSH ${version} `
  if (!title.startsWith(prefix)) return null
  const match = /^(L1|L2|L3) /u.exec(title.slice(prefix.length))
  return match?.[1] ?? null
}

export function validationReportMatchesRun(report, workflowRun, lock) {
  const tier = validationTierFromTitle(workflowRun.displayTitle, lock.version)
  const candidate = report?.candidate
  const candidateSha = candidate?.commit_sha
  return report?.tier === tier
    && report?.target?.repository === TARGET_REPO
    && ['main', 'custom'].includes(report?.target?.branch)
    && report?.target?.branch === workflowRun.headBranch
    && report?.upstream?.repository === UPSTREAM_REPO
    && report?.upstream?.version === lock.version
    && report?.upstream?.tag === lock.tag
    && report?.upstream?.commit_sha === candidateSha
    && candidate?.version === lock.version
    && candidate?.tag === lock.tag
    && FULL_SHA.test(candidateSha ?? '')
    && report?.execution?.run_id === String(workflowRun.databaseId)
    && report?.execution?.verifier_sha === workflowRun.headSha
    && report?.execution?.workflow_ref === `${TARGET_REPO}/.github/workflows/dsh-upstream-validation.yml@refs/heads/${workflowRun.headBranch}`
    && ['PASS', 'FAIL', 'BLOCKED', 'REVIEW_REQUIRED'].includes(report?.overall_status)
}

function validationReportFiles(root) {
  const found = []
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name === 'report.json' && directory !== root) found.push(path)
    }
  }
  walk(root)
  return found
}

function downloadValidationReports(runs, lock) {
  const relevant = runs.filter(run =>
    ['main', 'custom'].includes(run.headBranch)
    && run.event === 'workflow_dispatch'
    && validationTierFromTitle(run.displayTitle, lock.version) !== null)
  if (relevant.length === 0) return []
  const temporary = mkdtempSync(join(ROOT, '.tmp-dsh-validation-reports-'))
  try {
    return relevant.map(workflowRun => {
      if (!Number.isSafeInteger(workflowRun.databaseId) || workflowRun.databaseId <= 0) {
        return { ...workflowRun, report_error: 'workflow run ID is invalid' }
      }
      const directory = join(temporary, String(workflowRun.databaseId))
      const downloaded = run('gh', [
        'run', 'download', String(workflowRun.databaseId), '--repo', TARGET_REPO,
        '--pattern', 'dsh-validation-*', '--dir', directory,
      ], 120_000)
      if (!downloaded.ok) return { ...workflowRun, report_error: 'validation report artifact download failed' }
      let files
      try {
        files = validationReportFiles(directory)
      } catch {
        return { ...workflowRun, report_error: 'validation report artifact is missing' }
      }
      if (files.length !== 1) return { ...workflowRun, report_error: 'expected exactly one validation report artifact' }
      let report
      try {
        report = JSON.parse(readFileSync(files[0], 'utf8'))
      } catch {
        return { ...workflowRun, report_error: 'validation report artifact is not valid JSON' }
      }
      const tier = validationTierFromTitle(workflowRun.displayTitle, lock.version)
      const candidate = report?.candidate
      const candidateSha = candidate?.commit_sha
      if (!validationReportMatchesRun(report, workflowRun, lock)) {
        return { ...workflowRun, report_error: 'validation report identity is invalid' }
      }
      return {
        ...workflowRun,
        report: {
          tier,
          version: candidate.version,
          tag: candidate.tag,
          candidate_sha: candidateSha,
          overall_status: report.overall_status,
        },
      }
    })
  } finally {
    rmSync(temporary, { recursive: true, force: true })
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

export function parseValidationTiers(runs, version, commitSha) {
  const tiers = {}
  for (const tier of ['L1', 'L2', 'L3']) {
    const matching = (Array.isArray(runs) ? runs : [])
      .filter(run => ['main', 'custom'].includes(run?.headBranch)
        && run?.event === 'workflow_dispatch'
        && validationTierFromTitle(run?.displayTitle, version) === tier)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    const identityMismatches = matching.filter(run => run.report !== undefined
      && run.report.candidate_sha !== commitSha)
    const latest = matching[0]
    tiers[tier] = latest === undefined ? null : {
      run_id: latest.databaseId ?? null,
      status: latest.status ?? null,
      conclusion: latest.conclusion ?? null,
      created_at: latest.createdAt ?? null,
      title: latest.displayTitle,
      candidate_sha: latest.report?.candidate_sha ?? null,
      report_status: latest.report?.overall_status ?? null,
      report_error: latest.report_error ?? null,
      identity_mismatch: identityMismatches.length > 0,
      report_errors: typeof latest?.report_error === 'string' ? 1 : 0,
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
          detail: `No ${tier} report for DSH ${state.production_lock.version}@${state.production_lock.commit_sha} was found on trusted custom workflow dispatch.`,
        })
      } else if (run.report_error !== null || run.report_errors > 0) {
        blockers.push({
          code: `VALIDATION_${tier}_REPORT_INVALID`,
          detail: run.report_error ?? `${String(run.report_errors)} matching validation report(s) could not be verified.`,
        })
      } else if (run.identity_mismatch || run.candidate_sha !== state.production_lock.commit_sha) {
        blockers.push({
          code: `VALIDATION_${tier}_IDENTITY_MISMATCH`,
          detail: `${tier} report candidate does not match production lock commit ${state.production_lock.commit_sha}.`,
        })
      } else if (run.conclusion !== 'success') {
        blockers.push({
          code: `VALIDATION_${tier}_NOT_PASSED`,
          detail: `Latest DSH ${state.production_lock.version} ${tier} run ${String(run.run_id)} finished ${String(run.conclusion ?? run.status)}.`,
        })
      } else if (run.report_status !== 'PASS') {
        blockers.push({
          code: `VALIDATION_${tier}_REPORT_NOT_PASSED`,
          detail: `${tier} structured report finished ${String(run.report_status ?? 'unknown')}.`,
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
  const tiers = parseValidationTiers(raw.runs, lock.engine.version, lock.engine.commit)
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
  const expectedLock = { version: lock.engine.version, tag: lock.engine.ref, commit: lock.engine.commit }
  const reportRun = {
    databaseId: 1,
    displayTitle: 'DSH 0.3.0-rc.5 L1 PR #487 base-aa head-bb',
    headBranch: TARGET_BRANCH,
    headSha: 'b'.repeat(40),
  }
  const report = {
    tier: 'L1',
    target: { repository: TARGET_REPO, branch: TARGET_BRANCH },
    upstream: { repository: UPSTREAM_REPO, version: lock.engine.version, tag: lock.engine.ref, commit_sha: lock.engine.commit },
    candidate: { version: lock.engine.version, tag: lock.engine.ref, commit_sha: lock.engine.commit },
    execution: {
      run_id: String(reportRun.databaseId),
      verifier_sha: reportRun.headSha,
      workflow_ref: `${TARGET_REPO}/.github/workflows/dsh-upstream-validation.yml@refs/heads/${TARGET_BRANCH}`,
    },
    overall_status: 'PASS',
  }
  if (!validationReportMatchesRun(report, reportRun, expectedLock)) {
    throw new Error('trusted validation report identity was rejected')
  }
  if (validationReportMatchesRun({ ...report, execution: { ...report.execution, run_id: '2' } }, reportRun, expectedLock)) {
    throw new Error('validation report from a different run was accepted')
  }
  if (validationReportMatchesRun({ ...report, execution: { ...report.execution, verifier_sha: 'c'.repeat(40) } }, reportRun, expectedLock)) {
    throw new Error('validation report from a different workflow commit was accepted')
  }
  if (validationReportMatchesRun({ ...report, execution: { ...report.execution, workflow_ref: `${TARGET_REPO}/.github/workflows/dsh-upstream-validation.yml@refs/heads/custom` } }, reportRun, expectedLock)) {
    throw new Error('validation report from a different workflow ref was accepted')
  }
  const runs = [
    { databaseId: 1, displayTitle: 'DSH 0.3.0-rc.5 L1 PR #487 base-aa head-bb', conclusion: 'success', status: 'completed', headBranch: 'main', headSha: 'b'.repeat(40), event: 'workflow_dispatch', createdAt: '2026-12-23T13:54:35Z', report: { tier: 'L1', version: '0.3.0-rc.5', tag: 'dsh-v0.3.0-rc.5', candidate_sha: 'a'.repeat(40), overall_status: 'PASS' } },
    { databaseId: 2, displayTitle: 'DSH 0.3.0-rc.5 L2 PR #487 base-aa head-bb', conclusion: 'success', status: 'completed', headBranch: 'main', headSha: 'b'.repeat(40), event: 'workflow_dispatch', createdAt: '2026-12-23T14:54:35Z', report: { tier: 'L2', version: '0.3.0-rc.5', tag: 'dsh-v0.3.0-rc.5', candidate_sha: 'a'.repeat(40), overall_status: 'PASS' } },
    { databaseId: 3, displayTitle: 'DSH 0.3.0-rc.5 L3 PR #487 base-aa head-bb', conclusion: 'success', status: 'completed', headBranch: 'main', headSha: 'b'.repeat(40), event: 'workflow_dispatch', createdAt: '2026-12-23T15:54:35Z', report: { tier: 'L3', version: '0.3.0-rc.5', tag: 'dsh-v0.3.0-rc.5', candidate_sha: 'a'.repeat(40), overall_status: 'PASS' } },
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
  const wrongCandidate = buildState({
    lock,
    releases: [],
    pulls: [],
    runs: runs.map(run => ({ ...run, report: { ...run.report, candidate_sha: 'c'.repeat(40) } })),
    review: null,
    runtime: { version: '0.3.0-rc.5', source: 'cli --version', manifest_version: '0.3.0-rc.5', detail: 'measured' },
    lockHistory: { commit_sha: null, committed_at: null, subject: null },
    errors: { upstream: null, candidates: null, validation: null },
  })
  if (!wrongCandidate.upgrade_blockers.some(blocker => blocker.code === 'VALIDATION_L1_IDENTITY_MISMATCH')) {
    throw new Error('validation candidate SHA mismatch was not reported')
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
  const lock = readJson(LOCK_PATH)
  const validationRuns = runsResult.value === null ? null : downloadValidationReports(runsResult.value, {
    version: lock.engine.version,
    tag: lock.engine.ref,
    commit: lock.engine.commit,
  })
  const raw = {
    lock,
    releases: releases.value ?? [],
    pulls: pulls.value ?? [],
    runs: validationRuns ?? [],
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
    const commitSha = state.production_lock.commit_sha
    const tiers = state.latest_validation.tiers_by_tier
    const missing = ['L1', 'L2', 'L3'].filter(tier =>
      tiers[tier]?.conclusion !== 'success'
      || tiers[tier]?.candidate_sha !== commitSha
      || tiers[tier]?.report_status !== 'PASS'
      || tiers[tier]?.report_error !== null
      || tiers[tier]?.report_errors > 0
      || tiers[tier]?.identity_mismatch === true)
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
