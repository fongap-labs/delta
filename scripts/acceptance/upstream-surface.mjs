/**
 * Upstream DSH package-surface audit (G72-A01).
 *
 * Reads the package names of one pinned upstream release from the official
 * repository and compares them with the local workspace surface. The checked-in
 * baseline is the reviewed result; without `--write` any drift fails, so an
 * upstream change must be re-reviewed before it can influence a decision.
 *
 * Usage:
 *   node scripts/acceptance/upstream-surface.mjs [--write]
 *
 * Environment: DSH_UPSTREAM_DIR overrides the clone cache directory.
 */
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPOSITORY = 'https://github.com/deepseek-ai/deepseek-harness'
const TAG = 'dsh-v0.3.0-rc.4'
const WRITE = process.argv.includes('--write')
const CACHE = process.env.DSH_UPSTREAM_DIR ?? join(tmpdir(), 'delta-upstream-surface')
const BASELINE = new URL('./upstream-surface.json', import.meta.url)
const IGNORED_PACKAGE_DIRECTORIES = new Set(['node_modules', '.git', '.desktop-build'])

/** Package names of the upstream tree at the pinned tag, via a blobless fetch. */
function upstreamNames() {
  if (!existsSync(join(CACHE, '.git'))) {
    execFileSync('git', ['init', CACHE], { stdio: 'ignore' })
    execFileSync('git', ['-C', CACHE, 'remote', 'add', 'origin', REPOSITORY])
  }
  execFileSync('git', ['-C', CACHE, 'fetch', '--depth', '1', '--filter=blob:none', 'origin', `tag`, TAG], { stdio: 'ignore' })
  const commit = execFileSync('git', ['-C', CACHE, 'rev-parse', 'FETCH_HEAD^{commit}'], { encoding: 'utf8' }).trim()
  const listing = execFileSync('git', ['-C', CACHE, 'ls-tree', '-r', '--name-only', 'FETCH_HEAD'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const paths = listing.split('\n').filter(path => path.endsWith('package.json'))
  const batch = execFileSync('git', ['-C', CACHE, 'cat-file', '--batch'], {
    input: `${paths.map(path => `FETCH_HEAD:${path}`).join('\n')}\n`,
    maxBuffer: 512 * 1024 * 1024,
  })
  const names = []
  let offset = 0
  for (const path of paths) {
    const headerEnd = batch.indexOf(0x0a, offset)
    const header = batch.subarray(offset, headerEnd).toString()
    if (header.endsWith('missing')) { offset = headerEnd + 1; continue }
    const size = Number(header.split(' ')[2])
    const content = batch.subarray(headerEnd + 1, headerEnd + 1 + size).toString('utf8')
    offset = headerEnd + 1 + size + 1
    try {
      const name = JSON.parse(content).name
      if (typeof name === 'string') names.push(name)
    } catch {
      console.error(`upstream-surface: unparseable ${path}`)
    }
  }
  return { commit, names }
}

/** Reject an invalid or moved upstream tag before comparing its source surface. */
function assertPinnedCommit(tag, actualCommit, expectedCommit) {
  if (!/^[0-9a-f]{40}$/.test(actualCommit)) {
    throw new Error(`${tag} did not resolve to a full immutable commit SHA`)
  }
  if (!/^[0-9a-f]{40}$/.test(expectedCommit)) {
    throw new Error(`reviewed baseline has no valid immutable commit SHA for ${tag}`)
  }
  if (actualCommit !== expectedCommit) {
    throw new Error(`${tag} now resolves to ${actualCommit}; reviewed baseline pins ${expectedCommit}`)
  }
}

if (process.argv.includes('--self-test')) {
  const commit = 'a'.repeat(40)
  assert.doesNotThrow(() => assertPinnedCommit(TAG, commit, commit))
  assert.throws(() => assertPinnedCommit(TAG, 'b'.repeat(40), commit), /now resolves to/)
  assert.throws(() => assertPinnedCommit(TAG, 'invalid', commit), /full immutable commit SHA/)
  assert.throws(() => assertPinnedCommit(TAG, commit, 'invalid'), /reviewed baseline/)
  assert.equal(IGNORED_PACKAGE_DIRECTORIES.has('.desktop-build'), true)
  assert.equal(IGNORED_PACKAGE_DIRECTORIES.has('fixtures'), false)
  console.log('upstream-surface: immutable tag identity self-test passed')
  process.exit(0)
}

/** Every package.json below a directory, skipping installed and VCS trees. */
function packageFiles(dir) {
  const found = []
  const walk = path => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (IGNORED_PACKAGE_DIRECTORIES.has(entry.name)) continue
      const full = join(path, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name === 'package.json') found.push(full)
    }
  }
  walk(dir)
  return found
}

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
const localNames = [...new Set(['packages', 'apps', 'vendor']
  .flatMap(area => existsSync(join(root, area)) ? packageFiles(join(root, area)) : [])
  .map(file => JSON.parse(readFileSync(file, 'utf8')).name)
  .filter(name => typeof name === 'string'))].sort()
const upstreamResult = upstreamNames()
const upstream = [...new Set(upstreamResult.names)].sort()
const surface = {
  schemaVersion: 1,
  repository: REPOSITORY,
  tag: TAG,
  commit: upstreamResult.commit,
  upstreamPackages: upstream,
  localPackages: localNames,
  upstreamOnly: upstream.filter(name => !localNames.includes(name)),
  localOnly: localNames.filter(name => !upstream.includes(name)),
}
const serialized = `${JSON.stringify(surface, null, 2)}\n`
if (WRITE) {
  writeFileSync(BASELINE, serialized)
  console.log(`upstream-surface: wrote ${surface.upstreamPackages.length} upstream and ${surface.localPackages.length} local packages`)
} else {
  const baselineText = readFileSync(BASELINE, 'utf8')
  const baseline = JSON.parse(baselineText)
  try {
    assertPinnedCommit(TAG, upstreamResult.commit, baseline.commit)
  } catch (error) {
    console.error(`upstream-surface: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
  if (baselineText !== serialized) {
    console.error('upstream-surface: the upstream RC surface changed since the reviewed baseline')
    console.error('Re-review the differences, then run `node scripts/acceptance/upstream-surface.mjs --write`.')
    process.exit(1)
  }
  console.log(`upstream-surface: ${TAG} matches the reviewed baseline (${surface.upstreamOnly.length} upstream-only, ${surface.localOnly.length} local-only)`)
}
