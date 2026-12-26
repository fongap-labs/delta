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
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  inspectMirrorWorkflow,
  mirrorSnapshotMessage,
  parseMirrorSnapshotMessage,
  validateMirrorTarget,
} from './dsh-engine-mirror.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DELTA = 'fongap-labs/delta'
const DELTA_URL = `https://github.com/${DELTA}.git`
const UPSTREAM = 'deepseek-ai/deepseek-harness'
const UPSTREAM_URL = `https://github.com/${UPSTREAM}.git`
const TARGET_BRANCH = 'main'
const MIRROR_BRANCH = 'engine/dsh'
const MIRROR_BRANCH_REF = `refs/heads/${MIRROR_BRANCH}`
const MIRROR_WORKFLOW = 'dsh-engine-mirror.yml'
const MIRROR_JOB_NAME = 'Synchronize pure engine/dsh mirror'
const MIRROR_INSTALLATION_ACCOUNT = 'fongap-labs'
const MIRROR_INSTALLATION_REPOSITORIES = 'fongap-labs/delta'
const MIRROR_INSTALLATION_PERMISSIONS = 'contents:write,metadata:read,workflows:write'
const MIRROR_RUN_SOURCE_PATHS = [
  `.github/workflows/${MIRROR_WORKFLOW}`,
  '.node-version',
  'scripts/acceptance/dsh-mirror-app-identity.mjs',
  'scripts/acceptance/dsh-engine-mirror.mjs',
  'scripts/acceptance/dsh-upstream-candidate-report.mjs',
]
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

function ghJsonPages(path) {
  const pages = JSON.parse(gh(['api', path, '--paginate', '--slurp']))
  assert.ok(Array.isArray(pages) && pages.length > 0, `cannot paginate ${path}`)
  return pages
}

function ghJsonArrayPages(path) {
  const pages = ghJsonPages(path)
  assert.ok(pages.every(Array.isArray), `paginated ${path} response is not an array`)
  return pages.flat()
}

function ghWorkflowRuns(path) {
  const pages = ghJsonPages(path)
  const totalCount = pages[0]?.total_count
  assert.ok(Number.isSafeInteger(totalCount) && totalCount >= 0 && totalCount <= 1000, `${path} exceeds the complete audit range`)
  assert.ok(pages.every(page => page?.total_count === totalCount && Array.isArray(page.workflow_runs)), `${path} has inconsistent pages`)
  const runs = pages.flatMap(page => page.workflow_runs)
  assert.equal(runs.length, totalCount, `${path} pagination did not return every run`)
  return runs
}

function ghJsonAllowNotFound(path) {
  const result = spawnSync('gh', ['api', path], {
    encoding: 'utf8',
    env: { ...process.env },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim()
    if (/\bHTTP 404\b/u.test(detail)) return null
    throw new Error(`gh api ${path} failed (${String(result.status)}): ${detail.slice(-800)}`)
  }
  return JSON.parse(result.stdout ?? '')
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

function verifyIdentity(requestedTarget) {
  const mirrorRef = ghJson(`repos/${DELTA}/git/ref/heads/${MIRROR_BRANCH}`)
  assert.equal(mirrorRef.ref, `refs/heads/${MIRROR_BRANCH}`, 'mirror ref mismatch')
  assert.equal(mirrorRef.object?.type, 'commit', 'mirror ref does not point to a commit')
  assert.match(mirrorRef.object?.sha, FULL_SHA, 'mirror HEAD is not a full commit SHA')

  const mirrorCommit = ghJson(`repos/${DELTA}/git/commits/${mirrorRef.object.sha}`)
  const source = parseMirrorSnapshotMessage(mirrorCommit.message)
  assert.ok(source, 'mirror HEAD has no recognized upstream source mapping')
  assert.equal(mirrorCommit.parents.length, 0, 'mirror snapshot has one or more parents')
  const target = validateMirrorTarget({ tag: source.tag, version: source.version, sha: source.sha })
  if (requestedTarget !== null) assert.deepEqual(target, requestedTarget, 'mirror source mapping differs from the requested candidate')
  assert.equal(resolveUpstreamTag(target.tag), target.sha, `${target.tag} no longer resolves to ${target.sha}`)

  const upstreamCommit = ghJson(`repos/${UPSTREAM}/git/commits/${target.sha}`)
  assert.equal(mirrorCommit.sha, mirrorRef.object.sha, 'mirror commit object mismatch')
  assert.equal(upstreamCommit.sha, target.sha, 'upstream commit object mismatch')
  assert.equal(mirrorCommit.tree.sha, upstreamCommit.tree.sha, 'mirror tree differs from the official commit tree')
  assert.equal(source.tree, mirrorCommit.tree.sha, 'snapshot source mapping tree differs from mirror tree')
  assert.equal(mirrorCommit.message.trim(), mirrorSnapshotMessage(target, source.tree), 'snapshot message differs from source mapping')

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
  return { target, head: mirrorRef.object.sha, tree: mirrorCommit.tree.sha, blobs: blobs.length, workflows: workflows.length }
}

export function patternMatchesRef(pattern, ref, defaultBranch) {
  if (pattern === '~ALL') return true
  if (pattern === '~DEFAULT_BRANCH') return ref === `refs/heads/${defaultBranch}`
  if (typeof pattern !== 'string' || pattern.length === 0 || /[\[\]{}\\]/u.test(pattern)) return null
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        while (pattern[index + 1] === '*') index += 1
        source += '.*'
      } else {
        source += '[^/]*'
      }
    } else if (character === '?') {
      source += '[^/]'
    } else {
      source += /[\\^$.*+?()[\]{}|]/u.test(character) ? `\\${character}` : character
    }
  }
  source += '$'
  return new RegExp(source, 'u').test(ref)
}

export function rulesetApplies(ruleset, ref, defaultBranch) {
  const conditions = ruleset?.conditions?.ref_name
  if (conditions === undefined || !Array.isArray(conditions.include) || conditions.include.length === 0) {
    return { applies: true, ambiguous: true }
  }
  const includes = conditions.include.map(pattern => patternMatchesRef(pattern, ref, defaultBranch))
  if (conditions.exclude !== undefined && !Array.isArray(conditions.exclude)) {
    return { applies: true, ambiguous: true }
  }
  const excludes = (conditions.exclude ?? []).map(pattern => patternMatchesRef(pattern, ref, defaultBranch))
  if (excludes.some(result => result === true)) return { applies: false, ambiguous: false }
  if (!includes.some(result => result === true)) {
    const ambiguous = includes.some(result => result === null)
    return { applies: ambiguous, ambiguous }
  }
  return {
    applies: true,
    ambiguous: excludes.some(result => result === null),
  }
}

export function rulesetAppliesToMirrorRef(ruleset, ref, defaultBranch) {
  if (ruleset?.target === 'branch') return rulesetApplies(ruleset, ref, defaultBranch)
  if (ruleset?.target === 'push') return { applies: true, ambiguous: false }
  return { applies: false, ambiguous: false }
}

export function mirrorPullRequests(pulls, mirrorHead, targetBranch = TARGET_BRANCH) {
  assert.ok(Array.isArray(pulls), 'pull request response is not an array')
  return pulls.filter(pull => {
    const baseRef = pull?.base?.ref
    const headRef = pull?.head?.ref
    const headSha = pull?.head?.sha
    if (typeof baseRef !== 'string' || typeof headRef !== 'string' || typeof headSha !== 'string') {
      throw new Error('pull request response has incomplete branch identity')
    }
    if (baseRef !== targetBranch) return false
    const headRepository = pull.head?.repo?.full_name
    if (headRepository !== undefined && headRepository !== null && headRepository !== DELTA) {
      return headSha === mirrorHead
    }
    return headRef === MIRROR_BRANCH || headSha === mirrorHead
  })
}

export function releaseTargetsMirror(release, mirrorHead) {
  const target = release?.target_commitish
  return target === mirrorHead || target === MIRROR_BRANCH || target === MIRROR_BRANCH_REF
}

export function auditPushRuleset(ruleset, mirrorAppId) {
  assert.equal(ruleset?.target, 'push', 'push ruleset target is invalid')
  assert.ok(Number.isSafeInteger(mirrorAppId) && mirrorAppId > 0, 'mirror App ID is invalid')
  assert.ok(Array.isArray(ruleset.rules), `push ruleset ${String(ruleset.id)} has invalid rules`)
  const ruleTypes = ruleset.rules.map(rule => {
    assert.ok(typeof rule?.type === 'string' && rule.type.length > 0, `push ruleset ${String(ruleset.id)} has an invalid rule`)
    return rule.type
  })
  const bypassActors = ruleset.bypass_actors ?? []
  assert.ok(Array.isArray(bypassActors), `push ruleset ${String(ruleset.id)} has invalid bypass actors`)
  const mirrorBypass = bypassActors.length === 1
    && bypassActors[0].actor_type === 'Integration'
    && bypassActors[0].actor_id === mirrorAppId
    && bypassActors[0].bypass_mode === 'always'
  assert.ok(bypassActors.length === 0 || mirrorBypass, `push ruleset ${String(ruleset.id)} has an unapproved bypass actor`)
  if (ruleTypes.length > 0) {
    assert.ok(mirrorBypass, `push ruleset ${String(ruleset.id)} rules require an always bypass for the mirror App`)
  }
  return {
    id: ruleset.id,
    name: ruleset.name,
    bypassActorId: bypassActors[0]?.actor_id ?? null,
    ruleTypes,
  }
}

export function parseMirrorClientId(value) {
  assert.ok(typeof value === 'string' && /^[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*$/u.test(value), 'mirror App client ID is invalid')
  return value
}

export function parseMirrorAppIdentityMarker(message) {
  const match = /^dsh-engine-mirror: APP_ID ([1-9]\d*) CLIENT_ID ([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*) WORKFLOW_SHA ([0-9a-f]{40}) INSTALLATION_ID ([1-9]\d*) ACCOUNT (fongap-labs) REPOSITORY_SELECTION (selected) PERMISSIONS (contents:write,metadata:read,workflows:write) REPOSITORIES (fongap-labs\/delta)$/u.exec(message)
  if (match === null) return null
  const appId = Number(match[1])
  const installationId = Number(match[4])
  if (!Number.isSafeInteger(appId) || !Number.isSafeInteger(installationId)) return null
  return {
    appId,
    clientId: match[2],
    workflowSha: match[3],
    installationId,
    account: match[5],
    repositorySelection: match[6],
    permissions: match[7],
    repositories: match[8],
  }
}

export function parseWorkflowRunSteps(log, jobName = MIRROR_JOB_NAME) {
  const records = []
  for (const line of log.split(/\r?\n/u)) {
    const match = /^([^\t]+)\t([^\t]+)\t(\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (.*)$/u.exec(line)
    if (match === null || match[1] !== jobName) continue
    const timestamp = match[3].replace(/^\uFEFF/u, '')
    if (!Number.isFinite(Date.parse(timestamp))) continue
    const message = match[4].replace(/\u001b\[[0-?]*[ -/]*[@-~]|\^\[\[[0-?]*[ -/]*[@-~]/gu, '')
    records.push({ job: match[1], step: match[2], timestamp, message })
  }

  const steps = []
  let current = null
  for (const record of records) {
    if (record.message === '##[endgroup]') continue
    if (record.message.startsWith('##[group]Run ')) {
      if (current !== null) steps.push(current)
      current = { job: record.job, step: record.step, startedAt: record.timestamp, messages: [record.message] }
      continue
    }
    if (current !== null && current.job === record.job && current.step === record.step) {
      current.messages.push(record.message)
    }
  }
  if (current !== null) steps.push(current)
  return steps
}

export function workflowRunStepMessages(log, scriptName) {
  assert.ok(/^[a-z0-9-]+\.mjs$/u.test(scriptName), 'workflow script name is invalid')
  const command = `node scripts/acceptance/${scriptName}`
  return parseWorkflowRunSteps(log)
    .filter(step => step.messages.some(message => {
      const value = message.trim()
      return value === command || value.startsWith(`${command} `)
    }))
    .map(step => step.messages)
}

function exactJobTokenPermissions(source) {
  const lines = source.split(/\r?\n/u)
  const headers = lines.flatMap((line, index) => /^ {4}permissions:\s*$/u.test(line) ? [index] : [])
  assert.equal(headers.length, 1, 'workflow must define exactly one job token permission block')
  const permissions = []
  for (const line of lines.slice(headers[0] + 1)) {
    if (line.trim() === '') continue
    const indentation = line.match(/^ */u)?.[0].length ?? 0
    if (indentation <= 4) break
    const entry = /^ {6}([a-z_]+):\s*(read|write|none)\s*$/u.exec(line)
    assert.ok(entry !== null, 'job token permissions contain an unsupported entry')
    permissions.push(`${entry[1]}:${entry[2]}`)
  }
  return permissions.sort()
}

function workflowStepBlock(source, stepName) {
  const lines = source.split(/\r?\n/u)
  const steps = lines.flatMap((line, index) => /^ {6}- name:\s*(.*?)\s*$/u.test(line)
    ? [{ index, name: /^ {6}- name:\s*(.*?)\s*$/u.exec(line)?.[1] }]
    : [])
  const matches = steps.filter(step => step.name === stepName)
  assert.equal(matches.length, 1, `workflow must define exactly one ${stepName} step`)
  const start = matches[0].index
  const end = steps.find(step => step.index > start)?.index ?? lines.length
  return lines.slice(start, end).join('\n').trimEnd()
}

export function verifyWorkflow(source = readFileSync(join(ROOT, '.github', 'workflows', MIRROR_WORKFLOW), 'utf8')) {
  const trigger = inspectMirrorWorkflow(source)
  assert.equal(trigger.safe, true, `mirror workflow trigger is unsafe: ${trigger.reason}`)
  assert.deepEqual(trigger.events, ['workflow_dispatch'], 'mirror workflow must remain manually dispatched only')
  assert.match(source, /^permissions:\s*\{\}\s*$/mu, 'workflow must not grant the default token permissions')
  assert.deepEqual(exactJobTokenPermissions(source), ['contents:read'], 'workflow job token permissions changed')
  assert.match(source, /if:\s*github\.repository\s*==\s*'fongap-labs\/delta'\s*&&\s*github\.ref\s*==\s*'refs\/heads\/main'/u)
  assert.match(source, /ref:\s*\$\{\{\s*github\.workflow_sha\s*\}\}/u)
  assert.match(source, /persist-credentials:\s*false/u)
  assert.match(source, /^\s+owner:\s*fongap-labs\s*$/mu)
  assert.match(source, /^\s+repositories:\s*delta\s*$/mu)
  assert.match(source, /^ {4}name:\s*Synchronize pure engine\/dsh mirror\s*$/mu)
  assert.equal([...source.matchAll(/\$\{\{\s*vars\.DSH_MIRROR_CLIENT_ID\s*\}\}/gu)].length, 2, 'workflow must bind the same App client ID in exactly two places')
  assert.equal([...source.matchAll(/\$\{\{\s*secrets\.DSH_MIRROR_PRIVATE_KEY\s*\}\}/gu)].length, 2, 'workflow must bind the same App private key in exactly two places')
  assert.match(source, /^ {6}- name:\s*Verify configured mirror App identity\s*\r?\n {8}env:\s*\r?\n {10}DSH_MIRROR_CLIENT_ID:\s*\$\{\{\s*vars\.DSH_MIRROR_CLIENT_ID\s*\}\}\s*\r?\n {10}DSH_MIRROR_PRIVATE_KEY:\s*\$\{\{\s*secrets\.DSH_MIRROR_PRIVATE_KEY\s*\}\}\s*\r?\n {10}DSH_MIRROR_WORKFLOW_SHA:\s*\$\{\{\s*github\.workflow_sha\s*\}\}\s*\r?\n {8}run:\s*node scripts\/acceptance\/dsh-mirror-app-identity\.mjs\s*$/mu)
  assert.match(source, /^\s+client-id:\s*\$\{\{\s*vars\.DSH_MIRROR_CLIENT_ID\s*\}\}\s*$/mu)
  const identityStep = source.indexOf('name: Verify configured mirror App identity')
  const tokenStepName = 'Mint scoped mirror branch writer'
  const tokenStepBlock = [
    '      - name: Mint scoped mirror branch writer',
    '        id: writer',
    '        uses: actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1 # v3.2.0',
    '        with:',
    '          client-id: ${{ vars.DSH_MIRROR_CLIENT_ID }}',
    '          private-key: ${{ secrets.DSH_MIRROR_PRIVATE_KEY }}',
    '          owner: fongap-labs',
    '          repositories: delta',
    '          permission-contents: write',
    '          permission-workflows: write',
  ].join('\n')
  assert.equal(workflowStepBlock(source, tokenStepName), tokenStepBlock, 'mirror token action inputs or permissions changed')
  const tokenStep = source.indexOf(`name: ${tokenStepName}`)
  const syncStep = source.indexOf('name: Synchronize the pure engine mirror')
  assert.ok(identityStep >= 0 && identityStep < tokenStep && tokenStep < syncStep, 'App identity must be verified before token minting and mirror sync')
  const syncCommand = [
    '      - name: Synchronize the pure engine mirror',
    '        env:',
    '          DSH_MIRROR_TAG: ${{ inputs.candidate_tag }}',
    '          DSH_MIRROR_VERSION: ${{ inputs.candidate_version }}',
    '          DSH_MIRROR_SHA: ${{ inputs.candidate_sha }}',
    '          AW_DSH_MIRROR_TOKEN: ${{ steps.writer.outputs.token }}',
    '        shell: bash',
    '        run: |',
    '          set -Eeuo pipefail',
    '          node scripts/acceptance/dsh-engine-mirror.mjs \\',
    '            --candidate-tag "$DSH_MIRROR_TAG" \\',
    '            --candidate-version "$DSH_MIRROR_VERSION" \\',
    '            --candidate-sha "$DSH_MIRROR_SHA"',
  ].join('\n')
  assert.equal(workflowStepBlock(source, 'Synchronize the pure engine mirror'), syncCommand, 'workflow sync step must invoke the reviewed mirror script with all immutable candidate inputs')
  const tokenPermissions = [...source.matchAll(/^\s+permission-([a-z-]+):\s*(read|write)\s*$/gmu)]
    .map(match => `${match[1]}:${match[2]}`)
    .sort()
  assert.deepEqual(tokenPermissions, ['contents:write', 'workflows:write'], 'mirror App token permissions changed')
  return { events: trigger.events, tokenPermissions }
}

function verifyRuleset() {
  const repository = ghJson(`repos/${DELTA}`)
  assert.equal(repository.default_branch, TARGET_BRANCH, 'mirror target branch is not the default branch')
  const branch = ghJson(`repos/${DELTA}/branches/${MIRROR_BRANCH}`)
  assert.equal(branch.name, MIRROR_BRANCH, 'mirror branch metadata mismatch')
  assert.equal(branch.protected, true, 'mirror branch is not protected')
  const classicProtection = ghJsonAllowNotFound(`repos/${DELTA}/branches/${encodeURIComponent(MIRROR_BRANCH)}/protection`)
  assert.equal(classicProtection, null, 'mirror branch must not have separate classic branch protection')

  const rulesets = ghJsonArrayPages(`repos/${DELTA}/rulesets?per_page=100&includes_parents=true`)
  const matchingBranches = []
  const matchingPushes = []
  for (const item of rulesets) {
    if (!['branch', 'push'].includes(item.target) || item.enforcement !== 'active') continue
    const detail = ghJson(`repos/${DELTA}/rulesets/${item.id}?includes_parents=true`)
    const applies = rulesetAppliesToMirrorRef(detail, `refs/heads/${MIRROR_BRANCH}`, repository.default_branch)
    assert.equal(applies.ambiguous, false, `ruleset ${String(item.id)} has an unsupported target pattern`)
    if (applies.applies && detail.target === 'branch') matchingBranches.push(detail)
    if (applies.applies && detail.target === 'push') matchingPushes.push(detail)
  }
  assert.equal(matchingBranches.length, 1, 'expected exactly one active branch ruleset to apply to the mirror ref')
  const ruleset = matchingBranches[0]
  assert.deepEqual(ruleset.conditions?.ref_name?.include, [`refs/heads/${MIRROR_BRANCH}`], 'mirror ruleset must target only the mirror ref')
  assert.deepEqual(ruleset.conditions?.ref_name?.exclude ?? [], [], 'mirror ruleset must not exclude refs from its target')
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
  assert.ok(Number.isSafeInteger(bypass[0].actor_id) && bypass[0].actor_id > 0, 'mirror ruleset App bypass ID is invalid')
  const configuredApp = ghJson(`repos/${DELTA}/actions/variables/DSH_MIRROR_CLIENT_ID`)
  assert.equal(configuredApp.name, 'DSH_MIRROR_CLIENT_ID', 'mirror App client ID variable name mismatch')
  const mirrorClientId = parseMirrorClientId(configuredApp.value)
  const push = matchingPushes.map(item => auditPushRuleset(item, bypass[0].actor_id))
  return {
    id: ruleset.id,
    name: ruleset.name,
    bypassActorId: bypass[0].actor_id,
    mirrorClientId,
    push,
    classicProtection: 'absent',
  }
}

function verifyIsolation(mirrorHead) {
  const mirrorRuns = ghWorkflowRuns(`repos/${DELTA}/actions/runs?branch=${encodeURIComponent(MIRROR_BRANCH)}&per_page=100`)
  assert.equal(mirrorRuns.length, 0, 'a workflow run was triggered on the mirror branch')

  const pulls = ghJsonArrayPages(`repos/${DELTA}/pulls?state=all&base=${TARGET_BRANCH}&per_page=100`)
  const mirrorPulls = mirrorPullRequests(pulls, mirrorHead)
  assert.equal(mirrorPulls.length, 0, 'a mirror pull request targets the product branch')

  const releases = ghJsonArrayPages(`repos/${DELTA}/releases?per_page=100`)
  assert.ok(
    !releases.some(release => releaseTargetsMirror(release, mirrorHead)),
    'a release targets the mirror commit',
  )
  const tags = parseRemoteRefs(git(['ls-remote', '--tags', DELTA_URL]))
  for (const [ref, sha] of tags) {
    assert.notEqual(sha, mirrorHead, `tag ${ref} points at the mirror commit`)
  }
  return { mirrorWorkflowRuns: mirrorRuns.length, mirrorPullRequests: mirrorPulls.length, releasesAtMirror: 0, tagsAtMirror: 0 }
}

export function isTrustedMirrorRunCommit(runSha, headSha, isAncestor, changedPaths) {
  if (!FULL_SHA.test(runSha) || !FULL_SHA.test(headSha)) return false
  if (runSha === headSha) return true
  return isAncestor(runSha, headSha) && changedPaths(runSha, headSha).length === 0
}

function mirrorRunCommitIsTrusted(runSha, headSha) {
  return isTrustedMirrorRunCommit(
    runSha,
    headSha,
    (ancestor, descendant) => {
      try {
        git(['merge-base', '--is-ancestor', ancestor, descendant])
        return true
      } catch {
        return false
      }
    },
    (ancestor, descendant) => git([
      'diff', '--name-only', ancestor, descendant, '--', ...MIRROR_RUN_SOURCE_PATHS,
    ]).split('\n').filter(Boolean),
  )
}

function verifyMirrorRuns(target, mirrorHead, mirrorAppId, mirrorClientId, headSha) {
  // Historical mirror sync runs were dispatched on the former `custom` branch;
  // include them as immutable history alongside current `main` runs.
  const branches = [...new Set([TARGET_BRANCH, 'custom'])]
  const byId = new Map()
  for (const branch of branches) {
    for (const run of ghWorkflowRuns(`repos/${DELTA}/actions/workflows/${MIRROR_WORKFLOW}/runs?branch=${branch}&event=workflow_dispatch&per_page=100`)) {
      byId.set(run.id, {
        databaseId: run.id,
        status: run.status,
        conclusion: run.conclusion,
        event: run.event,
        headBranch: run.head_branch,
        headSha: run.head_sha,
        createdAt: run.created_at,
        url: run.html_url,
      })
    }
  }
  const runs = [...byId.values()]
  const successful = runs.filter(run =>
    run.status === 'completed'
    && run.conclusion === 'success'
    && run.event === 'workflow_dispatch'
    && branches.includes(run.headBranch)
    && mirrorRunCommitIsTrusted(run.headSha, headSha))
  assert.ok(successful.length >= 2, 'expected successful mirror sync and idempotence runs')
  const syncedMarker = `dsh-engine-mirror: SYNCED ${target.tag}@${target.sha} mirror=${mirrorHead}`
  const unchangedMarker = `dsh-engine-mirror: NO_CHANGE ${target.tag}@${target.sha} mirror=${mirrorHead}`
  let synced = null
  let unchanged = null
  const noChangeRuns = []
  let appBoundRuns = 0
  const workflowByCommit = new Map()
  for (const run of successful) {
    if (!workflowByCommit.has(run.headSha)) {
      const source = git(['show', `${run.headSha}:.github/workflows/${MIRROR_WORKFLOW}`])
      verifyWorkflow(source)
      workflowByCommit.set(run.headSha, true)
    }
    const log = gh(['run', 'view', String(run.databaseId), '--repo', DELTA, '--log'])
    const appSteps = workflowRunStepMessages(log, 'dsh-mirror-app-identity.mjs')
    const syncSteps = workflowRunStepMessages(log, 'dsh-engine-mirror.mjs')
    if (appSteps.length !== 1 || syncSteps.length !== 1) continue
    const appMarkers = appSteps[0].map(parseMirrorAppIdentityMarker).filter(marker => marker !== null)
    if (appMarkers.length !== 1
      || appMarkers[0].appId !== mirrorAppId
      || appMarkers[0].clientId !== mirrorClientId
      || appMarkers[0].workflowSha !== run.headSha
      || appMarkers[0].account !== MIRROR_INSTALLATION_ACCOUNT
      || appMarkers[0].repositorySelection !== 'selected'
      || appMarkers[0].permissions !== MIRROR_INSTALLATION_PERMISSIONS
      || appMarkers[0].repositories !== MIRROR_INSTALLATION_REPOSITORIES) continue
    appBoundRuns += 1
    const syncMarkers = syncSteps[0].filter(message => message === syncedMarker || message === unchangedMarker)
    if (syncMarkers.length !== 1) continue
    if (synced === null && syncMarkers[0] === syncedMarker) synced = run
    if (syncMarkers[0] === unchangedMarker) {
      noChangeRuns.push(run)
      if (unchanged === null) unchanged = run
    }
    if (synced !== null && unchanged !== null) break
  }
  // When the mirror tree already equals the authoritative upstream tree, a
  // SYNCED write is unnecessary; two distinct App-bound NO_CHANGE runs prove
  // both the synchronized state and idempotence without rewriting mirror history.
  if (synced === null && noChangeRuns.length >= 2) {
    const [first, second] = noChangeRuns
    if (first.databaseId !== second.databaseId) {
      synced = second
      unchanged = first
    }
  }
  assert.ok(synced !== null, `no successful App-bound SYNCED or paired NO_CHANGE runs found for ${target.tag}@${target.sha}`)
  assert.ok(unchanged !== null, `no successful App-bound NO_CHANGE run found for ${target.tag}@${target.sha}`)
  assert.notEqual(synced.databaseId, unchanged.databaseId, 'SYNCED and NO_CHANGE evidence must come from separate workflow runs')
  return { synced: synced.databaseId, unchanged: unchanged.databaseId, successfulRuns: successful.length, appBoundRuns }
}

function main() {
  const adopted = parseAdoptedEngine(readFileSync(join(ROOT, 'engine', 'lock.json'), 'utf8'))
  const requestedTarget = parseCandidateArgs(process.argv.slice(2))
  const identity = verifyIdentity(requestedTarget)
  const target = identity.target
  const trustedWorkflowSha = git(['rev-parse', 'HEAD'])
  const workflowSource = git(['show', `${trustedWorkflowSha}:.github/workflows/${MIRROR_WORKFLOW}`])
  const workflow = verifyWorkflow(workflowSource)
  const ruleset = verifyRuleset()
  const isolation = verifyIsolation(identity.head)
  const sync = verifyMirrorRuns(target, identity.head, ruleset.bypassActorId, ruleset.mirrorClientId, trustedWorkflowSha)
  console.log(`dsh-engine-mirror-audit: PASS identity tag=${target.tag} version=${target.version} source=${target.sha} mirror=${identity.head} tree=${identity.tree} blobs=${identity.blobs} workflows=${identity.workflows}`)
  console.log(`dsh-engine-mirror-audit: PASS workflow events=${workflow.events.join(',')} token_permissions=${workflow.tokenPermissions.join(',')}`)
  const pushRulesets = ruleset.push.map(item => `${item.id}:${item.name}:bypass=${item.bypassActorId ?? 'none'}`).join(',') || 'none'
  console.log(`dsh-engine-mirror-audit: PASS branch_ruleset id=${ruleset.id} name=${ruleset.name} bypass_actor=${ruleset.bypassActorId} classic_protection=${ruleset.classicProtection} push_rulesets=${pushRulesets}`)
  console.log(`dsh-engine-mirror-audit: PASS isolation mirror_runs=${isolation.mirrorWorkflowRuns} mirror_prs=${isolation.mirrorPullRequests} releases=${isolation.releasesAtMirror} tags=${isolation.tagsAtMirror}`)
  console.log(`dsh-engine-mirror-audit: PASS remote_sync synced_run=${sync.synced} no_change_run=${sync.unchanged} successful_runs=${sync.successfulRuns} app_bound_runs=${sync.appBoundRuns}`)
  console.log(`dsh-engine-mirror-audit: PASS app_installation account=${MIRROR_INSTALLATION_ACCOUNT} selection=selected permissions=${MIRROR_INSTALLATION_PERMISSIONS} repositories=${MIRROR_INSTALLATION_REPOSITORIES}`)
  console.log(`dsh-engine-mirror-audit: PASS production_lock tag=${adopted.tag} version=${adopted.version} sha=${adopted.sha} mirror_ahead=${String(target.sha !== adopted.sha)}`)
  console.log('dsh-engine-mirror-audit: remote mirror, ruleset, isolation, idempotence, and production lock verified')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main()
  } catch (error) {
    console.error(`dsh-engine-mirror-audit: FAIL ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
