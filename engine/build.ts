/**
 * Delta engine lock validator and runtime-manifest builder.
 *
 * `engine/lock.json` is the single manual selection point for the fixed DSH
 * version. This script validates that lock offline, cross-checks the recorded
 * upstream package surface against the workspace, and emits the runtime
 * manifest consumed by the desktop packaging flow.
 *
 * Usage:
 *   pnpm exec tsx engine/build.ts                 # validate (offline)
 *   pnpm exec tsx engine/build.ts --manifest      # validate and write engine/dist/runtime-manifest.json
 *   pnpm exec tsx engine/build.ts --refresh-surface --tree <github-tree.json>
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const SURFACE_PATH = join(ROOT, 'engine', 'upstream-surface.json')
const MANIFEST_PATH = join(ROOT, 'engine', 'dist', 'runtime-manifest.json')

/** The only upstream this engine may be locked to. */
export const UPSTREAM_REPOSITORY = 'https://github.com/deepseek-ai/deepseek-harness'

const FULL_SHA = /^[0-9a-f]{40}$/u
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u
const DIGEST = /^sha256:[0-9a-f]{64}$/u
const PACKAGE_PATH = /^(?:packages\/[^/]+\/[^/]+|apps\/[^/]+|vendor\/[^/]+)$/u

interface EngineLock {
  schema_version: number
  engine: {
    repository: string
    ref: string
    commit: string
    version: string
    contract_version: string
    selected_at: string
    selection: string
  }
  source: { mode: string, tarball_integrity: string | null }
  excluded: string[]
  bundled_plugin_bundles: string[]
  delta_plugin_groups: string[]
  patches: { id: string, path: string, digest: string }[]
}

interface UpstreamSurface {
  schema_version: number
  commit: string
  packages: string[]
}

/** A GitHub tree listing, as returned by the trees API. */
interface GithubTree {
  sha: string
  tree: { path: string, type: string }[]
  truncated?: boolean
}

function fail(message: string): never {
  console.error(`engine: ${message}`)
  process.exit(1)
}

function readJson<T>(path: string): T {
  if (!existsSync(path)) fail(`missing ${path}`)
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, '')) as T
}

/** Every workspace package path under packages/*, apps/* and vendor/*. */
function workspacePackages(): string[] {
  const paths: string[] = []
  for (const area of ['packages', 'apps', 'vendor']) {
    const areaDir = join(ROOT, area)
    if (!existsSync(areaDir)) continue
    if (area !== 'packages') {
      for (const entry of readdirSync(areaDir, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(areaDir, entry.name, 'package.json'))) paths.push(`${area}/${entry.name}`)
      }
      continue
    }
    for (const group of readdirSync(areaDir, { withFileTypes: true })) {
      if (!group.isDirectory()) continue
      for (const member of readdirSync(join(areaDir, group.name), { withFileTypes: true })) {
        if (member.isDirectory() && existsSync(join(areaDir, group.name, member.name, 'package.json'))) {
          paths.push(`packages/${group.name}/${member.name}`)
        }
      }
    }
  }
  return paths.sort()
}

/** Structural problems of the lock itself; every message is reported. */
function validateLock(lock: EngineLock): string[] {
  const problems: string[] = []
  if (lock.schema_version !== 1) problems.push('schema_version must be 1')
  if (lock.engine?.repository !== UPSTREAM_REPOSITORY) problems.push(`engine.repository must be ${UPSTREAM_REPOSITORY}`)
  if (typeof lock.engine?.commit !== 'string' || !FULL_SHA.test(lock.engine.commit)) problems.push('engine.commit must be a full 40-character lowercase SHA')
  if (typeof lock.engine?.version !== 'string' || !SEMVER.test(lock.engine.version)) problems.push('engine.version must be a semver')
  if (typeof lock.engine?.contract_version !== 'string' || lock.engine.contract_version === '') problems.push('engine.contract_version must be a non-empty string')
  if (Number.isNaN(Date.parse(lock.engine?.selected_at ?? ''))) problems.push('engine.selected_at must be an ISO date')
  if (typeof lock.engine?.selection !== 'string' || lock.engine.selection === '') problems.push('engine.selection must explain the choice')
  if (lock.source?.mode !== 'fixed-commit') problems.push('source.mode must be fixed-commit')
  if (lock.source?.tarball_integrity !== null && !DIGEST.test(lock.source.tarball_integrity)) problems.push('source.tarball_integrity must be null or a sha256 digest')
  for (const field of ['excluded', 'bundled_plugin_bundles', 'delta_plugin_groups'] as const) {
    if (!Array.isArray(lock[field]) || lock[field].some(entry => typeof entry !== 'string' || entry === '')) problems.push(`${field} must be an array of non-empty strings`)
  }
  if (!Array.isArray(lock.patches)) {
    problems.push('patches must be an array')
  } else {
    const ids = new Set<string>()
    for (const patch of lock.patches) {
      if (ids.has(patch.id)) problems.push(`duplicate patch id ${patch.id}`)
      ids.add(patch.id)
      if (!DIGEST.test(patch.digest)) problems.push(`patch ${patch.id} digest must be sha256`)
      if (existsSync(join(ROOT, patch.path))) {
        const actual = `sha256:${createHash('sha256').update(readFileSync(join(ROOT, patch.path))).digest('hex')}`
        if (actual !== patch.digest) problems.push(`patch ${patch.id} digest does not match ${patch.path}`)
      } else {
        problems.push(`patch ${patch.id} path missing: ${patch.path}`)
      }
    }
  }
  return problems
}

/** Whether one path is covered by a declared prefix. */
function underPrefix(path: string, prefixes: string[]): boolean {
  return prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}

const argv = process.argv.slice(2)
const mode = argv.includes('--manifest') ? 'manifest' : argv.includes('--refresh-surface') ? 'refresh-surface' : 'check'
const lock = readJson<EngineLock>(LOCK_PATH)
const lockProblems = validateLock(lock)
if (lockProblems.length > 0) fail(`lock.json is invalid:\n  ${lockProblems.join('\n  ')}`)

// The engine project must stay outside the root workspace so pnpm never hoists
// its dependencies into the product install.
const rootPackage = readJson<{ workspaces?: string[] }>(join(ROOT, 'package.json'))
if ((rootPackage.workspaces ?? []).some(workspace => workspace === 'engine' || workspace.startsWith('engine/'))) {
  fail('engine must not be a member of the root pnpm workspace')
}

if (mode === 'refresh-surface') {
  const treeIndex = argv.indexOf('--tree')
  const treePath = treeIndex === -1 ? undefined : argv[treeIndex + 1]
  if (treePath === undefined) fail('--refresh-surface requires --tree <github-tree.json>')
  const tree = readJson<GithubTree>(resolve(treePath))
  if (tree.truncated === true) fail('the GitHub tree listing is truncated; refusing to record a partial surface')
  if (tree.sha !== lock.engine.commit) fail(`tree commit ${tree.sha} does not match locked commit ${lock.engine.commit}`)
  const packages = tree.tree
    .filter(entry => entry.type === 'blob' && /^(?:packages\/[^/]+\/[^/]+|apps\/[^/]+|vendor\/[^/]+)\/package\.json$/u.test(entry.path))
    .map(entry => entry.path.replace(/\/package\.json$/u, ''))
    .sort()
  if (packages.length === 0) fail('the tree listing contains no packages')
  const surface: UpstreamSurface = { schema_version: 1, commit: lock.engine.commit, packages }
  writeFileSync(SURFACE_PATH, `${JSON.stringify(surface, null, 2)}\n`)
  console.log(`engine: refreshed upstream-surface.json with ${packages.length} packages at ${lock.engine.commit}`)
  process.exit(0)
}

const surface = readJson<UpstreamSurface>(SURFACE_PATH)
if (surface.schema_version !== 1) fail('upstream-surface.json schema_version must be 1')
if (surface.commit !== lock.engine.commit) {
  fail(`upstream-surface.json records ${surface.commit}, but lock.json selects ${lock.engine.commit}`)
}
if (!Array.isArray(surface.packages) || surface.packages.some(path => !PACKAGE_PATH.test(path))) {
  fail('upstream-surface.json packages must be package directory paths')
}

const local = workspacePackages()
const upstream = surface.packages.filter(path => !underPrefix(path, lock.excluded))
const missing = upstream.filter(path => !local.includes(path))
const extra = local.filter(path => !surface.packages.includes(path))

// Delta-owned plugin groups must not shadow an upstream package path.
for (const path of local) {
  if (underPrefix(path, lock.delta_plugin_groups) && surface.packages.includes(path)) {
    fail(`Delta plugin group member shadows an upstream package: ${path}`)
  }
}
// Every declared bundle and Delta plugin group must exist.
for (const path of [...lock.bundled_plugin_bundles, ...lock.delta_plugin_groups]) {
  if (!local.some(member => member === path || member.startsWith(`${path}/`))) fail(`declared group is missing: ${path}`)
}

const summary = {
  engine: {
    repository: lock.engine.repository,
    commit: lock.engine.commit,
    version: lock.engine.version,
    contract_version: lock.engine.contract_version,
  },
  upstream: {
    packages: surface.packages.length,
    experimental_excluded: surface.packages.length - upstream.length,
  },
  workspace: {
    packages: local.length,
    missing,
    delta_only: extra,
  },
}

console.log(`engine: locked to ${lock.engine.repository}@${lock.engine.commit} (${lock.engine.version})`)
console.log(`engine: upstream packages=${surface.packages.length} formal=${upstream.length} excluded=${surface.packages.length - upstream.length}`)
console.log(`engine: workspace packages=${local.length} missing=${missing.length} delta-only=${extra.length}`)
for (const path of missing) console.log(`engine: missing ${path}`)
for (const path of extra) console.log(`engine: delta-only ${path}`)

if (mode === 'manifest') {
  mkdirSync(dirname(MANIFEST_PATH), { recursive: true })
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(summary, null, 2)}\n`)
  console.log(`engine: wrote ${MANIFEST_PATH}`)
}
