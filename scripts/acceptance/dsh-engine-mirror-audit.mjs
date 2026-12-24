#!/usr/bin/env node
/**
 * Audit the real remote DSH engine mirror acceptance evidence.
 *
 * Read-only; requires an authenticated gh CLI for private repository metadata
 * and Actions logs. The audit verifies the mirror ref, upstream identity,
 * pure tree, branch ruleset, workflow/release isolation, idempotent rerun
 * evidence, and the independent production engine lock.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DELTA = 'fongap-labs/delta'
const DELTA_URL = `https://github.com/${DELTA}.git`
const UPSTREAM = 'deepseek-ai/deepseek-harness'
const UPSTREAM_URL = `https://github.com/${UPSTREAM}.git`
const TARGET_BRANCH = 'custom'
const MIRROR_BRANCH = 'engine/dsh'
const MIRROR_WORKFLOW = 'dsh-engine-mirror.yml'
const FULL_SHA = /^[0-9a-f]{40}$/u
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u
const FORBIDDEN_PATHS = new Set([
  'delta-tasks.json',
  'engine/lock.json',
  'upstream.lock.json',
  '.github/workflows/notify-action-worker.yml',
])

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().slice(-800)
    throw new Error(`${command} ${args.slice(0, 4).join(' ')} failed (${String(result.status)}): ${detail}`)
  }
  return result.stdout ?? ''
}

function gh(args) {
  return run('gh', args).trim()
}

function ghJson(path) {
  return JSON.parse(gh(['api', path]))
}

function git(args) {
  return run('git', args).trim()
}

export function parseRemoteRefs(output) {
  const refs = new Map()
  for (const line of output.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    const [sha, ref] = line.split('\t')
    if (!FULL_SHA.test(sha ?? '') || typeof ref !== 'string' || ref === '') continue
    refs.set(ref, sha)
  }
  return refs
}

export function parseAdoptedEngine(raw) {
  let lock
  try {
    lock = JSON.parse(raw)
  } catch {
    throw new Error('engine/lock.json is not valid JSON')
  }
  assert.equal(lock?.schema_version, 1, 'engine/lock.json: invalid schema version')
  assert.equal(lock?.engine?.repository, `https://github.com/${UPSTREAM}`, 'engine/lock.json: unexpected repository')
  assert.equal(lock?.source?.mode, 'fixed-commit', 'engine/lock.json: lock is not fixed-commit')
  assert.match(lock?.engine?.commit, FULL_SHA, 'engine/lock.json: invalid commit SHA')
  assert.match(lock?.engine?.ref, /^dsh-v/u, 'engine/lock.json: invalid release tag')
  assert.match(lock?.engine?.version, VERSION, 'engine/lock.json: invalid version')
  return { tag: lock.engine.ref, version: lock.engine.version, sha: lock.engine.commit }
}

function parseCandidateArgs(argv) {
  const values = new Map()
  const allowed = new Set(['--candidate-tag', '--candidate-version', '--candidate-sha'])
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!allowed.has(name) || value === undefined || value.startsWith('--')) {
      throw new Error(`unsupported argument: ${name ?? ''}`)
    }
    if (values.has(name)) throw new Error(`duplicate argument: ${name}`)
    values.set(name, value)
    index += 1
  }
  if (values.size === 0) return null
  if (values.size !== allowed.size) {
    throw new Error('--candidate-tag, --candidate-version, and --candidate-sha must be provided together')
  }
  const tag = values.get('--candidate-tag')
  const version = values.get('--candidate-version')
  const sha = values.get('--candidate-sha')
  assert.match(tag, /^dsh-v/u, 'invalid candidate tag')
  assert.match(version, VERSION, 'invalid candidate version')
  assert.match(sha, FULL_SHA, 'invalid candidate commit SHA')
  return { tag, version, sha }
}

export function resolveUpstreamTag(tag, remoteUrl = UPSTREAM_URL) {
  const directRef = `refs/tags/${tag}`
  const peeledRef = `refs/tags/${tag}^{}`
  const refs = parseRemoteRefs(git(['ls-remote', remoteUrl, directRef, peeledRef]))
  assert.ok(refs.has(directRef), `${tag} is missing from ${remoteUrl}`)
  return refs.get(peeledRef) ?? refs.get(directRef)
}

function verifyIdentity(target) {
  assert.equal(resolveUpstreamTag(target.tag), target.sha, `${target.tag} no longer resolves to ${target.sha}`)
  const mirrorRef = ghJson(`repos/${DELTA}/git/ref/heads/${MIRROR_BRANCH}`)
  assert.equal(mirrorRef.ref, `refs/heads/${MIRROR_BRANCH}`, 'mirror ref mismatch')
  assert.equal(mirrorRef.object?.type, 'commit', 'mirror ref does not point to a commit')
  assert.equal(mirrorRef.object?.sha, target.sha, 'mirror HEAD does not match the adopted immutable commit')

  const mirrorCommit = ghJson(`repos/${DELTA}/git/commits/${target.sha}`)
  const upstreamCommit = ghJson(`repos/${UPSTREAM}/git/commits/${target.sha}`)
  assert.equal(mirrorCommit.sha, target.sha, 'mirror commit object mismatch')
  assert.equal(upstreamCommit.sha, target.sha, 'upstream commit object mismatch')
  assert.equal(mirrorCommit.tree.sha, upstreamCommit.tree.sha, 'mirror tree differs from the official commit tree')
  assert.deepEqual(
    mirrorCommit.parents.map(parent => parent.sha),
    upstreamCommit.parents.map(parent => parent.sha),
    'mirror commit parents differ from upstream',
  )
  assert.equal(mirrorCommit.message, upstreamCommit.message, 'mirror commit message differs from upstream')

  const tree = ghJson(`repos/${DELTA}/git/trees/${mirrorCommit.tree.sha}?recursive=1`)
  assert.equal(tree.truncated, false, 'mirror tree listing is truncated')
  const blobs = tree.tree.filter(entry => entry.type === 'blob')
  const workflows = blobs
    .map(entry => entry.path)
    .filter(path => /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(path))
  assert.ok(blobs.length > 0, 'mirror tree has no blobs')
  assert.ok(workflows.length > 0, 'mirror tree has no upstream workflows')
  for (const forbidden of FORBIDDEN_PATHS) {
    assert.ok(!tree.tree.some(entry => entry.path === forbidden), `mirror tree contains forbidden Delta path ${forbidden}`)
  }
  return { tree: mirrorCommit.tree.sha, blobs: blobs.length, workflows: workflows.length }
}

function verifyRuleset() {
  const repository = ghJson(`repos/${DELTA}`)
  assert.equal(repository.default_branch, TARGET_BRANCH, 'mirror target branch is not the default branch')
  const branch = ghJson(`repos/${DELTA}/branches/${MIRROR_BRANCH}`)
  assert.equal(branch.name, MIRROR_BRANCH, 'mirror branch metadata mismatch')
  assert.equal(branch.protected, true, 'mirror branch is not protected')

  const rulesets = ghJson(`repos/${DELTA}/rulesets?per_page=100`)
  const matching = []
  for (const item of rulesets) {
    if (item.target !== 'branch') continue
    const detail = ghJson(`repos/${DELTA}/rulesets/${item.id}`)
    const include = detail.conditions?.ref_name?.include ?? []
    if (include.includes(`refs/heads/${MIRROR_BRANCH}`)) matching.push(detail)
  }
  assert.equal(matching.length, 1, 'expected exactly one branch ruleset targeting the mirror ref')
  const ruleset = matching[0]
  assert.equal(ruleset.enforcement, 'active', 'mirror ruleset is not active')
  const ruleTypes = new Set(ruleset.rules.map(rule => rule.type))
  for (const required of ['deletion', 'non_fast_forward', 'update']) {
    assert.ok(ruleTypes.has(required), `mirror ruleset is missing rule ${required}`)
  }
  for (const forbidden of ['pull_request', 'required_status_checks', 'merge_queue', 'required_deployments']) {
    assert.ok(!ruleTypes.has(forbidden), `mirror ruleset must not enable ${forbidden}`)
  }
  const bypass = ruleset.bypass_actors ?? []
  assert.equal(bypass.length, 1, 'mirror ruleset must have exactly one bypass actor')
  assert.equal(bypass[0].actor_type, 'Integration', 'mirror ruleset bypass is not a GitHub App')
  assert.equal(bypass[0].bypass_mode, 'always', 'mirror ruleset bypass mode must be always')
  return { id: ruleset.id, name: ruleset.name, bypassActorId: bypass[0].actor_id }
}

function verifyIsolation(target) {
  const mirrorRuns = ghJson(`repos/${DELTA}/actions/runs?branch=${encodeURIComponent(MIRROR_BRANCH)}&per_page=100`)
  assert.equal(mirrorRuns.total_count, 0, 'a workflow run was triggered on the mirror branch')

  const openPulls = ghJson(`repos/${DELTA}/pulls?state=open&base=${TARGET_BRANCH}&per_page=100`)
  assert.ok(Array.isArray(openPulls), 'cannot list open target-branch pull requests')
  assert.ok(
    !openPulls.some(pull => pull.head?.ref === MIRROR_BRANCH || pull.head?.sha === target.sha),
    'an automatic mirror pull request targets the product branch',
  )

  const releases = ghJson(`repos/${DELTA}/releases?per_page=100`)
  assert.ok(Array.isArray(releases), 'cannot list releases')
  assert.ok(
    !releases.some(release => release.target_commitish === target.sha),
    'a release targets the mirror commit',
  )
  const tags = parseRemoteRefs(git(['ls-remote', '--tags', DELTA_URL]))
  for (const [ref, sha] of tags) {
    assert.notEqual(sha, target.sha, `tag ${ref} points at the mirror commit`)
  }
  return { mirrorWorkflowRuns: 0, mirrorPullRequests: 0, releasesAtMirror: 0, tagsAtMirror: 0 }
}

function verifyMirrorRuns(target) {
  const runs = JSON.parse(gh([
    'run', 'list',
    '--repo', DELTA,
    '--workflow', MIRROR_WORKFLOW,
    '--limit', '20',
    '--json', 'databaseId,status,conclusion,event,headBranch,createdAt,url',
  ]))
  const successful = runs.filter(run =>
    run.status === 'completed'
    && run.conclusion === 'success'
    && run.event === 'workflow_dispatch'
    && run.headBranch === TARGET_BRANCH)
  assert.ok(successful.length >= 2, 'expected successful mirror sync and idempotence runs')
  const syncedMarker = `dsh-engine-mirror: SYNCED ${target.tag}@${target.sha} mirror=${target.sha}`
  const unchangedMarker = `dsh-engine-mirror: NO_CHANGE ${target.tag}@${target.sha} mirror=${target.sha}`
  let synced = null
  let unchanged = null
  for (const run of successful) {
    const log = gh(['run', 'view', String(run.databaseId), '--repo', DELTA, '--log'])
    if (synced === null && log.includes(syncedMarker)) synced = run
    if (unchanged === null && log.includes(unchangedMarker)) unchanged = run
    if (synced !== null && unchanged !== null) break
  }
  assert.ok(synced !== null, `no successful SYNCED run found for ${target.tag}@${target.sha}`)
  assert.ok(unchanged !== null, `no successful NO_CHANGE run found for ${target.tag}@${target.sha}`)
  return { synced: synced.databaseId, unchanged: unchanged.databaseId, successfulRuns: successful.length }
}

function main() {
  const adopted = parseAdoptedEngine(readFileSync(join(ROOT, 'engine', 'lock.json'), 'utf8'))
  const target = parseCandidateArgs(process.argv.slice(2)) ?? adopted
  const identity = verifyIdentity(target)
  const ruleset = verifyRuleset()
  const isolation = verifyIsolation(target)
  const sync = verifyMirrorRuns(target)
  console.log(`dsh-engine-mirror-audit: PASS identity tag=${target.tag} version=${target.version} sha=${target.sha} tree=${identity.tree} blobs=${identity.blobs} workflows=${identity.workflows}`)
  console.log(`dsh-engine-mirror-audit: PASS ruleset id=${ruleset.id} name=${ruleset.name} bypass_actor=${ruleset.bypassActorId}`)
  console.log(`dsh-engine-mirror-audit: PASS isolation mirror_runs=${isolation.mirrorWorkflowRuns} mirror_prs=${isolation.mirrorPullRequests} releases=${isolation.releasesAtMirror} tags=${isolation.tagsAtMirror}`)
  console.log(`dsh-engine-mirror-audit: PASS remote_sync synced_run=${sync.synced} no_change_run=${sync.unchanged} successful_runs=${sync.successfulRuns}`)
  console.log(`dsh-engine-mirror-audit: PASS production_lock tag=${adopted.tag} version=${adopted.version} sha=${adopted.sha} mirror_ahead=${String(target.sha !== adopted.sha)}`)
  console.log('dsh-engine-mirror-audit: remote mirror, ruleset, isolation, idempotence, and production lock verified')
}

try {
  main()
} catch (error) {
  console.error(`dsh-engine-mirror-audit: FAIL ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
