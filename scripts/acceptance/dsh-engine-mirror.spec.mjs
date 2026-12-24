import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, verify as verifySignature } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  MirrorError,
  assertMirrorWriteCredential,
  inspectMirrorWorkflow,
  isSafeMirrorWorkflow,
  mirrorUpdateMode,
  mirrorSnapshotMessage,
  parseMirrorSnapshotMessage,
  patternCanMatchBranch,
  pushMirrorRef,
  syncDshEngineMirror,
  validateMirrorTarget,
} from './dsh-engine-mirror.mjs'
import { auditPushRuleset, isTrustedMirrorRunCommit, mirrorPullRequests, parseMirrorAppIdentityMarker, parseMirrorClientId, patternMatchesRef, releaseTargetsMirror, rulesetApplies, rulesetAppliesToMirrorRef, verifyWorkflow, workflowRunStepMessages } from './dsh-engine-mirror-audit.mjs'
import { createGitHubAppJwt, resolveMirrorAppIdentity } from './dsh-mirror-app-identity.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const LOCK_BEFORE = createHash('sha256').update(readFileSync(LOCK_PATH, 'utf8')).digest('hex')
const FULL_SHA = /^[0-9a-f]{40}$/u
const TEMP_PREFIX = join(ROOT, '.tmp-dsh-engine-mirror-test-')

function run(cwd, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Mirror Test',
      GIT_AUTHOR_EMAIL: 'mirror-test',
      GIT_COMMITTER_NAME: 'Mirror Test',
      GIT_COMMITTER_EMAIL: 'mirror-test',
      ...options.env,
    },
    encoding: 'utf8',
    input: options.input,
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout.trim()
}

function bareRepo(path) {
  mkdirSync(path, { recursive: true })
  run(path, ['init', '--bare', '--quiet'])
  return path
}

function workRepo(path) {
  mkdirSync(path, { recursive: true })
  run(path, ['init', '--quiet', '-b', 'main'])
  return path
}

function writeFiles(repo, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(repo, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

function commit(repo, files, message) {
  writeFiles(repo, files)
  run(repo, ['add', '-A'])
  run(repo, ['commit', '--quiet', '-m', message])
  return run(repo, ['rev-parse', 'HEAD'])
}

function createUpstream(root) {
  const work = workRepo(join(root, 'upstream-work'))
  const upstream = bareRepo(join(root, 'upstream.git'))
  const base = commit(work, {
    'README.md': 'upstream base\n',
    '.github/workflows/ci.yml': 'on:\n  push:\n    branches: [master]\n',
  }, 'base')
  run(work, ['remote', 'add', 'origin', upstream])
  run(work, ['push', '--quiet', 'origin', 'main'])
  const release = commit(work, { 'README.md': 'upstream release\n' }, 'release')
  run(work, ['tag', 'dsh-v1.2.3-rc.1', release])
  run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.3-rc.1'])
  return { work, upstream, release }
}

function captureError(action) {
  try {
    action()
    assert.fail('expected MirrorError')
  } catch (error) {
    assert.ok(error instanceof MirrorError, `expected MirrorError, got ${error}`)
    return error
  }
}

function syncMirror(input) {
  return syncDshEngineMirror({ actorName: 'mirror-test', actorId: '1234567', ...input })
}

function remoteHead(target) {
  const output = run(target, ['ls-remote', target, 'refs/heads/engine/dsh'])
  const line = output.split('\n').find(Boolean)
  if (line === undefined) return null
  const [sha, ref] = line.split('\t')
  assert.equal(ref, 'refs/heads/engine/dsh')
  assert.match(sha, FULL_SHA)
  return sha
}

function mirrorIdentityMarker({ appId = 42, clientId, workflowSha, installationId = 77 }) {
  return `dsh-engine-mirror: APP_ID ${appId} CLIENT_ID ${clientId} WORKFLOW_SHA ${workflowSha} INSTALLATION_ID ${installationId} ACCOUNT fongap-labs REPOSITORY_SELECTION selected PERMISSIONS contents:write,metadata:read,workflows:write REPOSITORIES fongap-labs/delta`
}

function mirrorInstallation(overrides = {}) {
  return {
    id: 77,
    app_id: 42,
    target_type: 'Organization',
    account: { login: 'fongap-labs' },
    repository_selection: 'selected',
    suspended_at: null,
    permissions: { contents: 'write', workflows: 'write', metadata: 'read' },
    ...overrides,
  }
}

function mirrorIdentityFetch({ clientId, app = { id: 42, client_id: clientId }, installations = [mirrorInstallation()], accessToken = { token: 'ephemeral-installation-token' }, repositories = { total_count: 1, repositories: [{ full_name: 'fongap-labs/delta' }] }, requests = [] }) {
  return async (url, options) => {
    requests.push({ url, method: options?.method ?? 'GET', authorization: options?.headers?.Authorization, body: options?.body })
    const ok = value => ({ ok: true, status: 200, json: async () => value })
    if (url.pathname.endsWith('/app')) return ok(app)
    if (url.pathname.endsWith('/app/installations')) return ok(installations)
    if (url.pathname.endsWith('/access_tokens')) return ok(accessToken)
    if (url.pathname.endsWith('/installation/repositories')) return ok(repositories)
    throw new Error(`unexpected GitHub API request ${url.href}`)
  }
}

test('workflow trigger audit rejects only automatic triggers a mirror push could run', () => {
  const safe = [
    'on:\n  push:\n    branches: [master]\n',
    'on:\n  push:\n    branches:\n      - main\n      - master\n',
    "on:\n  push:\n    branches: ['release/dsh-*']\n",
    'on:\n  push:\n    tags: ["dsh-v*"]\n',
    'on: workflow_dispatch\n',
    'on: [workflow_dispatch, pull_request]\n',
    'on:\n  pull_request_target:\n    branches: [master]\n',
    'on:\n  schedule:\n    - cron: "17 0 * * *"\n',
  ]
  const unsafe = [
    'on: push\n',
    'on:\n  push:\n',
    'on:\n  push: {}\n',
    'on:\n  push:\n    branches: ["*"]\n',
    'on:\n  push:\n    branches: [engine/dsh]\n',
    'on:\n  push:\n    branches: [engine/**]\n',
    'on:\n  push:\n    branches-ignore: [master]\n',
    'on:\n  push:\n    paths: [src/**]\n',
    'on:\n  push:\n    branches: [master]\n    tags: [dsh-v*]\n    unknown: [x]\n',
    'on:\n  pull_request:\n  unknown_event:\n',
    '',
  ]
  for (const source of safe.slice(0, -1)) assert.equal(isSafeMirrorWorkflow(source), true, source)
  assert.equal(isSafeMirrorWorkflow(''), false)
  for (const source of unsafe) assert.equal(isSafeMirrorWorkflow(source), false, source)
  assert.equal(inspectMirrorWorkflow('on:\n  push:\n    branches: [master]\n').events[0], 'push')
  assert.equal(patternCanMatchBranch('master'), false)
  assert.equal(patternCanMatchBranch('engine/**'), true)
  assert.equal(patternCanMatchBranch('*'), true)
  assert.equal(patternCanMatchBranch('!master'), true)
  assert.equal(mirrorUpdateMode(null, false), 'create')
  assert.equal(mirrorUpdateMode('a'.repeat(40), true), 'unchanged')
  assert.equal(mirrorUpdateMode('a'.repeat(40), false), 'replace')
  assert.doesNotThrow(() => validateMirrorTarget({ tag: 'dsh-v1.2.3-rc.1', version: '1.2.3-rc.1', sha: 'a'.repeat(40) }))
  assert.throws(() => validateMirrorTarget({ tag: 'dsh-v1.2.3', version: '1.2.4', sha: 'a'.repeat(40) }), /does not match/u)
  assert.throws(() => validateMirrorTarget({ tag: 'dsh-v1.2.3', version: '1.2.3', sha: 'bad' }), /full lowercase SHA/u)
  assert.throws(
    () => assertMirrorWriteCredential('https://github.com/fongap-labs/delta.git', ''),
    error => error instanceof MirrorError && error.code === 'MIRROR_WRITE_TOKEN_MISSING' && error.exitCode === 77,
  )
  assert.doesNotThrow(() => assertMirrorWriteCredential('https://github.com/fongap-labs/delta.git', 'not-a-secret'))
})

test('ruleset audit matches exact and glob refs and fails closed on ambiguous patterns', () => {
  assert.deepEqual(verifyWorkflow(), {
    events: ['workflow_dispatch'],
    tokenPermissions: ['contents:write', 'workflows:write'],
  })
  const workflowSource = readFileSync(join(ROOT, '.github', 'workflows', 'dsh-engine-mirror.yml'), 'utf8')
  const expandedPermissions = workflowSource.replace('      contents: read', '      contents: read\n      actions: write')
  assert.notEqual(expandedPermissions, workflowSource)
  assert.throws(() => verifyWorkflow(expandedPermissions), /workflow job token permissions changed/u)
  const tokenMutations = [
    ['client-id: ${{ vars.DSH_MIRROR_CLIENT_ID }}', 'client-id: ${{ vars.OTHER_APP_CLIENT_ID }}'],
    ['private-key: ${{ secrets.DSH_MIRROR_PRIVATE_KEY }}', 'private-key: ${{ secrets.OTHER_APP_PRIVATE_KEY }}'],
    ['owner: fongap-labs', 'owner: another-owner'],
    ['repositories: delta', 'repositories: another-repository'],
    ['permission-contents: write', 'permission-contents: read'],
    ['permission-workflows: write', 'permission-workflows: read'],
    ['actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1', 'example/other-action@bcd2ba49218906704ab6c1aa796996da409d3eb1'],
  ]
  for (const [before, after] of tokenMutations) {
    const changed = workflowSource.replace(before, after)
    assert.notEqual(changed, workflowSource)
    assert.throws(() => verifyWorkflow(changed))
  }
  const ref = 'refs/heads/engine/dsh'
  assert.equal(patternMatchesRef(ref, ref, 'custom'), true)
  assert.equal(patternMatchesRef('refs/heads/engine/*', ref, 'custom'), true)
  assert.equal(patternMatchesRef('refs/heads/**', ref, 'custom'), true)
  assert.equal(patternMatchesRef('refs/heads/custom', ref, 'custom'), false)
  assert.equal(patternMatchesRef('~DEFAULT_BRANCH', ref, 'custom'), false)
  assert.deepEqual(rulesetApplies({ conditions: { ref_name: { include: ['refs/heads/**'], exclude: [] } } }, ref, 'custom'), {
    applies: true,
    ambiguous: false,
  })
  assert.deepEqual(rulesetApplies({ conditions: { ref_name: { include: ['refs/heads/**'], exclude: [ref] } } }, ref, 'custom'), {
    applies: false,
    ambiguous: false,
  })
  assert.deepEqual(rulesetApplies({ conditions: { ref_name: { include: ['refs/heads/[engine]/*'] } } }, ref, 'custom'), {
    applies: true,
    ambiguous: true,
  })
  assert.deepEqual(rulesetApplies({ conditions: { ref_name: { include: ['refs/heads/custom'] } } }, ref, 'custom'), {
    applies: false,
    ambiguous: false,
  })
  assert.deepEqual(rulesetAppliesToMirrorRef({ target: 'push', conditions: { repository_name: { include: ['fongap-labs/delta'] } } }, ref, 'custom'), {
    applies: true,
    ambiguous: false,
  })
  assert.deepEqual(rulesetApplies({ conditions: {} }, ref, 'custom'), {
    applies: true,
    ambiguous: true,
  })
  assert.deepEqual(mirrorPullRequests([
    { state: 'closed', base: { ref: 'custom' }, head: { ref: 'engine/dsh', sha: 'a'.repeat(40), repo: { full_name: 'fongap-labs/delta' } } },
    { state: 'merged', base: { ref: 'custom' }, head: { ref: 'removed-branch', sha: 'b'.repeat(40), repo: { full_name: 'fongap-labs/delta' } } },
    { state: 'open', base: { ref: 'main' }, head: { ref: 'engine/dsh', sha: 'c'.repeat(40), repo: { full_name: 'fongap-labs/delta' } } },
    { state: 'closed', base: { ref: 'custom' }, head: { ref: 'engine/dsh', sha: 'd'.repeat(40), repo: { full_name: 'example/fork' } } },
  ], 'b'.repeat(40)), [
    { state: 'closed', base: { ref: 'custom' }, head: { ref: 'engine/dsh', sha: 'a'.repeat(40), repo: { full_name: 'fongap-labs/delta' } } },
    { state: 'merged', base: { ref: 'custom' }, head: { ref: 'removed-branch', sha: 'b'.repeat(40), repo: { full_name: 'fongap-labs/delta' } } },
  ])
})

test('push ruleset audit requires the mirror App to bypass every active push rule', () => {
  const ruleset = {
    id: 77,
    name: 'Protect pushes',
    target: 'push',
    rules: [{ type: 'file_path_restriction', parameters: { restricted_file_paths: ['blocked.txt'] } }],
    bypass_actors: [{ actor_type: 'Integration', actor_id: 42, bypass_mode: 'always' }],
  }
  assert.deepEqual(auditPushRuleset(ruleset, 42), {
    id: 77,
    name: 'Protect pushes',
    bypassActorId: 42,
    ruleTypes: ['file_path_restriction'],
  })
  assert.throws(() => auditPushRuleset({ ...ruleset, bypass_actors: [] }, 42), /rules require an always bypass/u)
  assert.throws(() => auditPushRuleset({ ...ruleset, bypass_actors: [{ actor_type: 'Integration', actor_id: 43, bypass_mode: 'always' }] }, 42), /unapproved bypass actor/u)
  assert.deepEqual(auditPushRuleset({ ...ruleset, rules: [], bypass_actors: [] }, 42), {
    id: 77,
    name: 'Protect pushes',
    bypassActorId: null,
    ruleTypes: [],
  })
})

test('mirror workflow evidence binds successful runs to the configured GitHub App client ID', () => {
  const clientId = 'Iv1.8a61f9b3a7aba766'
  const workflowSha = 'a'.repeat(40)
  const marker = mirrorIdentityMarker({ clientId, workflowSha })
  assert.equal(parseMirrorClientId(clientId), clientId)
  assert.throws(() => parseMirrorClientId('client-id with spaces'), /client ID is invalid/u)
  assert.deepEqual(parseMirrorAppIdentityMarker(marker), {
    appId: 42,
    clientId,
    workflowSha,
    installationId: 77,
    account: 'fongap-labs',
    repositorySelection: 'selected',
    permissions: 'contents:write,metadata:read,workflows:write',
    repositories: 'fongap-labs/delta',
  })
  assert.equal(parseMirrorAppIdentityMarker(`${marker}!`), null)
  assert.equal(parseMirrorAppIdentityMarker(`dsh-engine-mirror: APP_ID 9007199254740992 CLIENT_ID ${clientId} WORKFLOW_SHA ${workflowSha} INSTALLATION_ID 77 ACCOUNT fongap-labs REPOSITORY_SELECTION selected PERMISSIONS contents:write,metadata:read,workflows:write REPOSITORIES fongap-labs/delta`), null)
  assert.equal(parseMirrorAppIdentityMarker(marker.replace('ACCOUNT fongap-labs', 'ACCOUNT other-org')), null)
  assert.equal(parseMirrorAppIdentityMarker(marker.replace('PERMISSIONS contents:write,metadata:read,workflows:write', 'PERMISSIONS contents:write,workflows:write')), null)
  assert.equal(parseMirrorAppIdentityMarker(marker.replace('REPOSITORIES fongap-labs/delta', 'REPOSITORIES fongap-labs/other')), null)
  assert.equal(releaseTargetsMirror({ target_commitish: 'engine/dsh' }, 'a'.repeat(40)), true)
  assert.equal(releaseTargetsMirror({ target_commitish: 'refs/heads/engine/dsh' }, 'a'.repeat(40)), true)
  assert.equal(releaseTargetsMirror({ target_commitish: 'a'.repeat(40) }, 'a'.repeat(40)), true)
  assert.equal(releaseTargetsMirror({ target_commitish: 'custom' }, 'a'.repeat(40)), false)
})

test('mirror run log evidence is restricted to timestamped commands in the expected job and script block', () => {
  const job = 'Synchronize pure engine/dsh mirror'
  const clientId = 'Iv1.8a61f9b3a7aba766'
  const workflowSha = 'a'.repeat(40)
  const marker = mirrorIdentityMarker({ clientId, workflowSha })
  const stamp = '2026-12-25T00:00:00.000Z'
  const line = (jobName, message, timestamp = stamp) => `${jobName}\tUNKNOWN STEP\t${timestamp} ${message}`
  const log = [
    line(job, '##[group]Run node scripts/acceptance/dsh-mirror-app-identity.mjs'),
    line(job, '^[[36;1mnode scripts/acceptance/dsh-mirror-app-identity.mjs^[[0m'),
    line(job, '##[endgroup]'),
    line(job, marker),
    line(job, 'dsh-engine-mirror: SYNCED unrelated marker'),
    line(job, '##[group]Run set -Eeuo pipefail'),
    line(job, '^[[36;1mnode scripts/acceptance/dsh-engine-mirror.mjs \\^[[0m'),
    line(job, '##[endgroup]'),
    line(job, 'dsh-engine-mirror: SYNCED dsh-v1.2.3-rc.1@source mirror=snapshot'),
    line(job, '##[group]Run untrusted-command'),
    line(job, '##[endgroup]'),
    line(job, marker),
    line(job, '##[group]Run node scripts/acceptance/other.mjs'),
    line(job, 'node scripts/acceptance/other.mjs'),
    line(job, '##[endgroup]'),
    line(job, marker),
    line('Another job', '##[group]Run node scripts/acceptance/dsh-mirror-app-identity.mjs'),
    line('Another job', 'node scripts/acceptance/dsh-mirror-app-identity.mjs'),
    line('Another job', '##[endgroup]'),
    line('Another job', marker),
    line(job, '##[group]Run node scripts/acceptance/dsh-mirror-app-identity.mjs', 'invalid timestamp'),
    line(job, 'node scripts/acceptance/dsh-mirror-app-identity.mjs', 'invalid timestamp'),
    line(job, marker, 'invalid timestamp'),
    line(job, '##[endgroup]', 'invalid timestamp'),
  ].join('\n')
  const appSteps = workflowRunStepMessages(log, 'dsh-mirror-app-identity.mjs')
  const syncSteps = workflowRunStepMessages(log, 'dsh-engine-mirror.mjs')
  assert.equal(appSteps.length, 1)
  assert.deepEqual(appSteps[0].filter(message => parseMirrorAppIdentityMarker(message) !== null), [marker])
  assert.equal(syncSteps.length, 1)
  assert.deepEqual(syncSteps[0].filter(message => message.startsWith('dsh-engine-mirror: SYNCED ')), [
    'dsh-engine-mirror: SYNCED dsh-v1.2.3-rc.1@source mirror=snapshot',
  ])
})

test('mirror App identity resolves the numeric App ID with a short-lived client-ID JWT', async () => {
  const clientId = 'Iv1.8a61f9b3a7aba766'
  const nowSeconds = 1_800_000_000
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicKey = keys.publicKey
  const requests = []
  const identity = await resolveMirrorAppIdentity({
    clientId,
    privateKey,
    apiUrl: 'https://api.github.test/',
    nowSeconds,
    fetchImpl: mirrorIdentityFetch({ clientId, requests }),
  })
  assert.deepEqual(identity, {
    appId: 42,
    clientId,
    installation: {
      id: 77,
      account: 'fongap-labs',
      repositorySelection: 'selected',
      permissions: ['contents:write', 'metadata:read', 'workflows:write'],
      repositories: ['fongap-labs/delta'],
    },
  })
  assert.deepEqual(requests.map(request => request.url.href), [
    'https://api.github.test/app',
    'https://api.github.test/app/installations?per_page=100',
    'https://api.github.test/app/installations/77/access_tokens',
    'https://api.github.test/installation/repositories?per_page=100',
  ])
  assert.deepEqual(requests.map(request => request.method), ['GET', 'GET', 'POST', 'GET'])
  for (const request of requests.slice(0, 3)) {
    const token = request.authorization.replace(/^Bearer /u, '')
    const [header, payload, signature] = token.split('.')
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')), { alg: 'RS256', typ: 'JWT' })
    assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), {
      iat: nowSeconds - 60,
      exp: nowSeconds + 540,
      iss: clientId,
    })
    assert.equal(verifySignature('RSA-SHA256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url')), true)
  }
  assert.equal(requests[2].body, '{}')
  assert.equal(requests[3].authorization, 'Bearer ephemeral-installation-token')
  assert.match(createGitHubAppJwt({ clientId, privateKey, nowSeconds }), /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u)
  await assert.rejects(resolveMirrorAppIdentity({
    clientId,
    privateKey,
    apiUrl: 'https://api.github.test',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ id: 42, client_id: 'OtherClientId123456789' }) }),
  }), /client ID mismatch/u)
  await assert.rejects(resolveMirrorAppIdentity({ clientId, privateKey, apiUrl: 'http://api.github.test' }), /must use HTTPS/u)
})

test('mirror run commit trust requires trusted ancestry and unchanged workflow and mirror scripts', () => {
  const runSha = 'a'.repeat(40)
  const headSha = 'b'.repeat(40)
  assert.equal(isTrustedMirrorRunCommit(runSha, runSha, () => false, () => ['changed']), true)
  assert.equal(isTrustedMirrorRunCommit(runSha, headSha, () => true, () => []), true)
  assert.equal(isTrustedMirrorRunCommit(runSha, headSha, () => false, () => []), false)
  assert.equal(isTrustedMirrorRunCommit(runSha, headSha, () => true, () => ['scripts/acceptance/dsh-engine-mirror.mjs']), false)
  assert.equal(isTrustedMirrorRunCommit(runSha, headSha, () => true, () => ['.node-version']), false)
  assert.equal(isTrustedMirrorRunCommit(runSha, headSha, () => true, () => ['scripts/acceptance/dsh-upstream-candidate-report.mjs']), false)
  assert.equal(isTrustedMirrorRunCommit('invalid', headSha, () => true, () => []), false)
  assert.equal(isTrustedMirrorRunCommit(runSha, 'invalid', () => true, () => []), false)
})

test('mirror App installation audit fails closed on scope, permission, repository, or token drift', async () => {
  const clientId = 'Iv1.8a61f9b3a7aba766'
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const resolve = options => resolveMirrorAppIdentity({
    clientId,
    privateKey,
    apiUrl: 'https://api.github.test',
    fetchImpl: mirrorIdentityFetch({ clientId, ...options }),
  })
  const cases = [
    [{ installations: [mirrorInstallation(), mirrorInstallation({ id: 78 })] }, /exactly one installation/u],
    [{ installations: [mirrorInstallation({ app_id: 43 })] }, /different App/u],
    [{ installations: [mirrorInstallation({ target_type: 'User' })] }, /not an organization installation/u],
    [{ installations: [mirrorInstallation({ account: { login: 'other-owner' } })] }, /installation account must be fongap-labs/u],
    [{ installations: [mirrorInstallation({ repository_selection: 'all' })] }, /select repositories explicitly/u],
    [{ installations: [mirrorInstallation({ suspended_at: '2026-12-25T00:00:00Z' })] }, /installation is suspended/u],
    [{ installations: [mirrorInstallation({ permissions: { contents: 'write', workflows: 'write', metadata: 'read', actions: 'write' } })] }, /unapproved permission actions/u],
    [{ installations: [mirrorInstallation({ permissions: { contents: 'read', workflows: 'write', metadata: 'read' } })] }, /contents permission must be write/u],
    [{ installations: [mirrorInstallation({ permissions: { contents: 'write', workflows: 'read', metadata: 'read' } })] }, /workflows permission must be write/u],
    [{ installations: [mirrorInstallation({ permissions: { contents: 'write', workflows: 'write', metadata: 'write' } })] }, /metadata permission must be read/u],
    [{ accessToken: {} }, /installation token is missing/u],
    [{ repositories: { total_count: 2, repositories: [{ full_name: 'fongap-labs/delta' }] } }, /exactly one repository/u],
    [{ repositories: { total_count: 1, repositories: [{ full_name: 'fongap-labs/other' }] } }, /must only access fongap-labs\/delta/u],
  ]
  for (const [options, pattern] of cases) {
    await assert.rejects(resolve(options), pattern)
  }
})

test('mirror sync creates parentless source snapshots, maps their source, and is idempotent', () => {
  const root = mkdtempSync(TEMP_PREFIX)
  try {
    const { upstream, release } = createUpstream(root)
    const target = bareRepo(join(root, 'target.git'))
    const first = syncMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(first.status, 'SYNCED')
    assert.equal(first.mode, 'create')
    assert.equal(first.previous_head, null)
    assert.notEqual(first.head, release)
    assert.equal(first.workflows_checked, 1)
    assert.equal(remoteHead(target), first.head)
    assert.equal(run(target, ['rev-parse', `${first.head}^{tree}`]), run(upstream, ['rev-parse', `${release}^{tree}`]))
    assert.equal(run(target, ['rev-list', '--parents', '-n', '1', first.head]), first.head)
    assert.equal(run(target, ['show', '-s', '--format=%B', first.head]), mirrorSnapshotMessage({
      tag: 'dsh-v1.2.3-rc.1', version: '1.2.3-rc.1', sha: release,
    }, run(upstream, ['rev-parse', `${release}^{tree}`])))
    assert.deepEqual(parseMirrorSnapshotMessage(run(target, ['show', '-s', '--format=%B', first.head])), {
      format: 'delta-dsh-engine-v1',
      repository: 'deepseek-ai/deepseek-harness',
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      tree: run(upstream, ['rev-parse', `${release}^{tree}`]),
    })
    assert.equal(run(target, ['cat-file', '-t', `${first.head}^{commit}`]), 'commit')
    assert.notEqual(spawnSync('git', ['--git-dir', target, 'cat-file', '-e', `${release}^{commit}`]).status, 0)
    const second = syncMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(second.status, 'NO_CHANGE')
    assert.equal(second.mode, 'unchanged')
    assert.equal(second.head, first.head)
    assert.equal(remoteHead(target), first.head)

    const legacyTarget = bareRepo(join(root, 'legacy-target.git'))
    run(legacyTarget, ['fetch', '--quiet', upstream, `${release}:refs/heads/engine/dsh`])
    const migrated = syncMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: legacyTarget,
    })
    assert.equal(migrated.status, 'SYNCED')
    assert.equal(migrated.mode, 'replace')
    assert.equal(migrated.previous_head, release)
    assert.notEqual(migrated.head, release)
    assert.equal(run(legacyTarget, ['rev-list', '--parents', '-n', '1', migrated.head]), migrated.head)
    assert.equal(run(legacyTarget, ['rev-parse', `${migrated.head}^{tree}`]), run(upstream, ['rev-parse', `${release}^{tree}`]))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('mirror sync rejects tag movement, unsafe workflows, source downgrades, and stale leases', () => {
  const root = mkdtempSync(TEMP_PREFIX)
  try {
    const { work, upstream, release } = createUpstream(root)
    const target = bareRepo(join(root, 'target.git'))

    const moved = captureError(() => syncMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: '0'.repeat(40),
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(moved.code, 'UPSTREAM_TAG_MISMATCH')
    assert.equal(remoteHead(target), null)

    const missing = captureError(() => syncMirror({
      tag: 'dsh-v9.9.9-rc.1',
      version: '9.9.9-rc.1',
      sha: 'a'.repeat(40),
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(missing.code, 'UPSTREAM_TAG_MISSING')
    assert.equal(remoteHead(target), null)

    const unsafe = commit(work, {
      '.github/workflows/push.yml': 'on:\n  push:\n    branches: [engine/dsh]\n',
    }, 'unsafe workflow')
    run(work, ['tag', 'dsh-v1.2.4-rc.1', unsafe])
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.4-rc.1'])
    const blocked = captureError(() => syncMirror({
      tag: 'dsh-v1.2.4-rc.1',
      version: '1.2.4-rc.1',
      sha: unsafe,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(blocked.code, 'UNSAFE_UPSTREAM_WORKFLOW')
    assert.equal(remoteHead(target), null)

    const first = syncMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(first.status, 'SYNCED')

    rmSync(join(work, '.github', 'workflows', 'push.yml'))
    const newer = commit(work, { 'README.md': 'upstream newer\n' }, 'newer release')
    run(work, ['tag', 'dsh-v1.2.5-rc.1', newer])
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.5-rc.1'])
    const advanced = syncMirror({
      tag: 'dsh-v1.2.5-rc.1',
      version: '1.2.5-rc.1',
      sha: newer,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(advanced.status, 'SYNCED')
    assert.equal(advanced.mode, 'replace')
    assert.equal(advanced.previous_head, first.head)
    assert.notEqual(remoteHead(target), newer)
    assert.equal(remoteHead(target), advanced.head)
    assert.equal(run(target, ['rev-list', '--parents', '-n', '1', advanced.head]), advanced.head)
    assert.equal(run(target, ['rev-parse', `${advanced.head}^{tree}`]), run(upstream, ['rev-parse', `${newer}^{tree}`]))

    const downgrade = captureError(() => syncMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(downgrade.code, 'MIRROR_VERSION_REGRESSION')
    assert.equal(remoteHead(target), advanced.head)

    const newer2 = commit(work, { 'README.md': 'upstream lease target\n' }, 'lease target')
    run(work, ['tag', 'dsh-v1.2.4-rc.2', newer])
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.4-rc.2'])
    const lowerAtSameSource = captureError(() => syncMirror({
      tag: 'dsh-v1.2.4-rc.2',
      version: '1.2.4-rc.2',
      sha: newer,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(lowerAtSameSource.code, 'MIRROR_VERSION_REGRESSION')

    run(work, ['tag', 'dsh-v1.2.4-rc.3', newer2])
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.4-rc.3'])
    const lowerAtDescendant = captureError(() => syncMirror({
      tag: 'dsh-v1.2.4-rc.3',
      version: '1.2.4-rc.3',
      sha: newer2,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(lowerAtDescendant.code, 'MIRROR_VERSION_REGRESSION')

    run(work, ['tag', '--force', 'dsh-v1.2.5-rc.1', newer2])
    run(work, ['push', '--force', '--quiet', 'origin', 'refs/tags/dsh-v1.2.5-rc.1'])
    const reusedVersion = captureError(() => syncMirror({
      tag: 'dsh-v1.2.5-rc.1',
      version: '1.2.5-rc.1',
      sha: newer2,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(reusedVersion.code, 'MIRROR_VERSION_REUSED')

    const divergentWork = workRepo(join(root, 'divergent-work'))
    const divergent = commit(divergentWork, { 'README.md': 'divergent release\n' }, 'divergent release')
    run(divergentWork, ['remote', 'add', 'origin', upstream])
    run(divergentWork, ['tag', 'dsh-v1.2.6-rc.1', divergent])
    run(divergentWork, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.6-rc.1'])
    const nonFastForward = captureError(() => syncMirror({
      tag: 'dsh-v1.2.6-rc.1',
      version: '1.2.6-rc.1',
      sha: divergent,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(nonFastForward.code, 'NON_FAST_FORWARD_MIRROR')

    run(work, ['tag', 'dsh-v1.2.7-rc.1', newer2])
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.7-rc.1'])
    const local = bareRepo(join(root, 'local-push.git'))
    run(local, ['fetch', '--quiet', upstream, 'refs/tags/dsh-v1.2.7-rc.1:refs/tags/dsh-v1.2.7-rc.1'])
    const newerTree = run(local, ['rev-parse', `${newer2}^{tree}`])
    const snapshot = run(local, ['commit-tree', newerTree, '-F', '-'], {
      input: `${mirrorSnapshotMessage({ tag: 'dsh-v1.2.7-rc.1', version: '1.2.7-rc.1', sha: newer2 }, newerTree)}\n`,
    })
    const conflict = captureError(() => pushMirrorRef({
      repository: local,
      targetUrl: target,
      targetRef: 'refs/heads/engine/dsh',
      targetSha: snapshot,
      expectedHead: release,
    }))
    assert.equal(conflict.code, 'MIRROR_CONFLICT')
    assert.equal(remoteHead(target), advanced.head)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('annotated tags resolve to their peeled commit and token is required before remote access', () => {
  const root = mkdtempSync(TEMP_PREFIX)
  try {
    const { work, upstream, release } = createUpstream(root)
    run(work, ['tag', '-a', 'dsh-v1.2.6-rc.1', '-m', 'annotated candidate', release])
    const tagObject = run(work, ['rev-parse', 'dsh-v1.2.6-rc.1'])
    assert.notEqual(tagObject, release)
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.6-rc.1'])
    const target = bareRepo(join(root, 'target.git'))
    const result = syncMirror({
      tag: 'dsh-v1.2.6-rc.1',
      version: '1.2.6-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(result.status, 'SYNCED')
    assert.notEqual(result.head, release)
    assert.equal(remoteHead(target), result.head)
    assert.equal(run(target, ['rev-list', '--parents', '-n', '1', result.head]), result.head)

    const waiting = captureError(() => syncMirror({
      tag: 'dsh-v1.2.6-rc.1',
      version: '1.2.6-rc.1',
      sha: release,
      targetUrl: 'https://example.invalid/unused.git',
      token: '',
    }))
    assert.equal(waiting.code, 'MIRROR_WRITE_TOKEN_MISSING')
    assert.equal(waiting.status, 'WAITING_APPROVAL')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('mirror CLI self-test and lock isolation remain intact', () => {
  const result = spawnSync(process.execPath, ['scripts/acceptance/dsh-engine-mirror.mjs', '--self-test'], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /self-test passed/u)
  assert.equal(createHash('sha256').update(readFileSync(LOCK_PATH, 'utf8')).digest('hex'), LOCK_BEFORE)
  assert.equal(existsSync(join(ROOT, 'engine', 'dsh')), false)
})
