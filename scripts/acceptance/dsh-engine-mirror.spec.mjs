import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  MirrorError,
  assertMirrorWriteCredential,
  inspectMirrorWorkflow,
  isSafeMirrorWorkflow,
  mirrorUpdateMode,
  patternCanMatchBranch,
  pushMirrorRef,
  syncDshEngineMirror,
  validateMirrorTarget,
} from './dsh-engine-mirror.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const LOCK_BEFORE = createHash('sha256').update(readFileSync(LOCK_PATH, 'utf8')).digest('hex')
const FULL_SHA = /^[0-9a-f]{40}$/u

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
  return { work, upstream, base, release }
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

function remoteHead(target) {
  const output = run(target, ['ls-remote', target, 'refs/heads/engine/dsh'])
  const line = output.split('\n').find(Boolean)
  if (line === undefined) return null
  const [sha, ref] = line.split('\t')
  assert.equal(ref, 'refs/heads/engine/dsh')
  assert.match(sha, FULL_SHA)
  return sha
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
  assert.equal(mirrorUpdateMode(null, 'a'.repeat(40)), 'create')
  assert.equal(mirrorUpdateMode('a'.repeat(40), 'a'.repeat(40)), 'unchanged')
  assert.equal(mirrorUpdateMode('a'.repeat(40), 'b'.repeat(40)), 'update')
  assert.doesNotThrow(() => validateMirrorTarget({ tag: 'dsh-v1.2.3-rc.1', version: '1.2.3-rc.1', sha: 'a'.repeat(40) }))
  assert.throws(() => validateMirrorTarget({ tag: 'dsh-v1.2.3', version: '1.2.4', sha: 'a'.repeat(40) }), /does not match/u)
  assert.throws(() => validateMirrorTarget({ tag: 'dsh-v1.2.3', version: '1.2.3', sha: 'bad' }), /full lowercase SHA/u)
  assert.throws(
    () => assertMirrorWriteCredential('https://github.com/fongap-labs/delta.git', ''),
    error => error instanceof MirrorError && error.code === 'MIRROR_WRITE_TOKEN_MISSING' && error.exitCode === 77,
  )
  assert.doesNotThrow(() => assertMirrorWriteCredential('https://github.com/fongap-labs/delta.git', 'not-a-secret'))
})

test('mirror sync creates the pure ref, preserves upstream history, and is idempotent', () => {
  const root = mkdtempSync(join(tmpdir(), 'delta-dsh-mirror-test-'))
  try {
    const { upstream, base, release } = createUpstream(root)
    const target = bareRepo(join(root, 'target.git'))
    const first = syncDshEngineMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(first.status, 'SYNCED')
    assert.equal(first.mode, 'create')
    assert.equal(first.previous_head, null)
    assert.equal(first.head, release)
    assert.equal(first.workflows_checked, 1)
    assert.equal(remoteHead(target), release)
    assert.equal(run(target, ['rev-parse', 'refs/heads/engine/dsh^{tree}']), run(upstream, ['rev-parse', `${release}^{tree}`]))
    assert.equal(run(target, ['merge-base', '--is-ancestor', base, release]).length, 0)
    assert.equal(run(target, ['cat-file', '-t', `${release}^{commit}`]), 'commit')

    const second = syncDshEngineMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(second.status, 'NO_CHANGE')
    assert.equal(second.mode, 'unchanged')
    assert.equal(second.head, release)
    assert.equal(remoteHead(target), release)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('mirror sync rejects tag movement, unsafe workflows, and non-fast-forward updates before writing', () => {
  const root = mkdtempSync(join(tmpdir(), 'delta-dsh-mirror-test-'))
  try {
    const { work, upstream, release } = createUpstream(root)
    const target = bareRepo(join(root, 'target.git'))

    const moved = captureError(() => syncDshEngineMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: '0'.repeat(40),
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(moved.code, 'UPSTREAM_TAG_MISMATCH')
    assert.equal(remoteHead(target), null)

    const missing = captureError(() => syncDshEngineMirror({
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
    const blocked = captureError(() => syncDshEngineMirror({
      tag: 'dsh-v1.2.4-rc.1',
      version: '1.2.4-rc.1',
      sha: unsafe,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(blocked.code, 'UNSAFE_UPSTREAM_WORKFLOW')
    assert.equal(remoteHead(target), null)

    const first = syncDshEngineMirror({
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
    const advanced = syncDshEngineMirror({
      tag: 'dsh-v1.2.5-rc.1',
      version: '1.2.5-rc.1',
      sha: newer,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(advanced.status, 'SYNCED')
    assert.equal(advanced.mode, 'fast-forward')
    assert.equal(advanced.previous_head, release)
    assert.equal(remoteHead(target), newer)

    const downgrade = captureError(() => syncDshEngineMirror({
      tag: 'dsh-v1.2.3-rc.1',
      version: '1.2.3-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    }))
    assert.equal(downgrade.code, 'NON_FAST_FORWARD_MIRROR')
    assert.equal(remoteHead(target), newer)

    const newer2 = commit(work, { 'README.md': 'upstream lease target\n' }, 'lease target')
    run(work, ['tag', 'dsh-v1.2.7-rc.1', newer2])
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.7-rc.1'])
    const local = bareRepo(join(root, 'local-push.git'))
    run(local, ['fetch', '--quiet', upstream, 'refs/tags/dsh-v1.2.7-rc.1:refs/tags/dsh-v1.2.7-rc.1'])
    const conflict = captureError(() => pushMirrorRef({
      repository: local,
      targetUrl: target,
      targetRef: 'refs/heads/engine/dsh',
      targetSha: newer2,
      expectedHead: release,
    }))
    assert.equal(conflict.code, 'MIRROR_CONFLICT')
    assert.equal(remoteHead(target), newer)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('annotated tags resolve to their peeled commit and token is required before remote access', () => {
  const root = mkdtempSync(join(tmpdir(), 'delta-dsh-mirror-test-'))
  try {
    const { work, upstream, release } = createUpstream(root)
    run(work, ['tag', '-a', 'dsh-v1.2.6-rc.1', '-m', 'annotated candidate', release])
    const tagObject = run(work, ['rev-parse', 'dsh-v1.2.6-rc.1'])
    assert.notEqual(tagObject, release)
    run(work, ['push', '--quiet', 'origin', 'refs/tags/dsh-v1.2.6-rc.1'])
    const target = bareRepo(join(root, 'target.git'))
    const result = syncDshEngineMirror({
      tag: 'dsh-v1.2.6-rc.1',
      version: '1.2.6-rc.1',
      sha: release,
      sourceUrl: upstream,
      targetUrl: target,
    })
    assert.equal(result.status, 'SYNCED')
    assert.equal(result.head, release)
    assert.equal(remoteHead(target), release)

    const waiting = captureError(() => syncDshEngineMirror({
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
