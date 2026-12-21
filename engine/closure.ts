/**
 * Delta engine runtime closure.
 *
 * Resolves the workspace dependency closure of the CLI entry from package
 * manifests, classifies every member as upstream engine code or a Delta
 * plugin, and freezes the result in engine/closure.json. Packing and the
 * clean-directory startup acceptance consume this closure; nothing here
 * touches the network.
 *
 * Usage:
 *   pnpm exec tsx engine/closure.ts            # verify against the frozen closure
 *   pnpm exec tsx engine/closure.ts --write    # rewrite the frozen closure
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOCK_PATH = join(ROOT, 'engine', 'lock.json')
const SURFACE_PATH = join(ROOT, 'engine', 'upstream-surface.json')
const CLOSURE_PATH = join(ROOT, 'engine', 'closure.json')
const ENTRY = 'apps/cli'
const WRITE = process.argv.includes('--write')

interface Manifest {
  name: string
  version: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

interface EngineLock {
  engine: { commit: string }
  excluded: string[]
  delta_plugin_groups: string[]
  delta_extension_packages: string[]
}

interface UpstreamSurface {
  commit: string
  packages: string[]
}

function fail(message: string): never {
  console.error(`engine-closure: ${message}`)
  process.exit(1)
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, '')) as T
}

/** Every workspace package path with its parsed manifest. */
function workspace(): Map<string, Manifest> {
  const found = new Map<string, Manifest>()
  for (const area of ['packages', 'apps', 'vendor']) {
    const areaDir = join(ROOT, area)
    if (!existsSync(areaDir)) continue
    const groups = area === 'packages'
      ? readdirSync(areaDir, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(group =>
        readdirSync(join(areaDir, group.name), { withFileTypes: true })
          .filter(member => member.isDirectory())
          .map(member => [`${area}/${group.name}/${member.name}`, join(areaDir, group.name, member.name)] as const))
      : readdirSync(areaDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => [`${area}/${entry.name}`, join(areaDir, entry.name)] as const)
    for (const [path, dir] of groups) {
      if (!existsSync(join(dir, 'package.json'))) continue
      found.set(path, readJson<Manifest>(join(dir, 'package.json')))
    }
  }
  return found
}

function underPrefix(path: string, prefixes: string[]): boolean {
  return prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}

const lock = readJson<EngineLock>(LOCK_PATH)
const surface = readJson<UpstreamSurface>(SURFACE_PATH)
if (surface.commit !== lock.engine.commit) fail('upstream surface does not match the locked commit')

const packages = workspace()
const byName = new Map<string, string>()
for (const [path, manifest] of packages) {
  if (byName.has(manifest.name)) fail(`duplicate package name ${manifest.name}: ${byName.get(manifest.name)} and ${path}`)
  byName.set(manifest.name, path)
}
if (!packages.has(ENTRY)) fail(`entry package is missing: ${ENTRY}`)

// Breadth-first over runtime dependency edges; peers and optional deps are
// part of the installed product too, devDependencies are not.
const members = new Set<string>([ENTRY])
const external = new Map<string, Set<string>>()
const queue = [ENTRY]
while (queue.length > 0) {
  const path = queue.shift() as string
  const manifest = packages.get(path) as Manifest
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
    for (const [name, range] of Object.entries(manifest[field] ?? {}).sort(([one], [other]) => one.localeCompare(other))) {
      const target = byName.get(name)
      if (target === undefined) {
        if (!external.has(name)) external.set(name, new Set())
        external.get(name)?.add(range)
        continue
      }
      if (!members.has(target)) {
        members.add(target)
        queue.push(target)
      }
    }
  }
}

const rows = [...members].sort().map(path => {
  const manifest = packages.get(path) as Manifest
  const isDeltaPlugin = underPrefix(path, lock.delta_plugin_groups)
  const isDeltaExtension = underPrefix(path, lock.delta_extension_packages)
  if (isDeltaPlugin && isDeltaExtension) fail(`closure member is classified twice: ${path}`)
  if (!isDeltaPlugin && !isDeltaExtension && !surface.packages.includes(path)) fail(`closure member is neither Delta-owned nor in the upstream surface: ${path}`)
  if (!isDeltaPlugin && !isDeltaExtension && underPrefix(path, lock.excluded)) fail(`closure member is an excluded upstream package: ${path}`)
  return {
    path,
    name: manifest.name,
    version: manifest.version,
    origin: isDeltaPlugin ? 'delta-plugin' : isDeltaExtension ? 'delta-extension' : 'upstream',
  }
})

const closure = {
  schema_version: 1,
  engine_commit: lock.engine.commit,
  entry: ENTRY,
  members: rows,
  external_dependencies: [...external.entries()]
    .sort(([one], [other]) => one.localeCompare(other))
    .map(([name, ranges]) => ({ name, ranges: [...ranges].sort() })),
  counts: {
    members: rows.length,
    delta_plugins: rows.filter(row => row.origin === 'delta-plugin').length,
    delta_extensions: rows.filter(row => row.origin === 'delta-extension').length,
    upstream: rows.filter(row => row.origin === 'upstream').length,
    external_dependencies: external.size,
  },
}

const serialized = `${JSON.stringify(closure, null, 2)}\n`
if (WRITE) {
  writeFileSync(CLOSURE_PATH, serialized)
  console.log(`engine-closure: wrote ${CLOSURE_PATH}`)
} else {
  if (readFileSync(CLOSURE_PATH, 'utf8') !== serialized) {
    fail('the workspace closure differs from the frozen engine/closure.json; run with --write only when intended')
  }
  console.log(`engine-closure: ${closure.counts.members} members (${closure.counts.upstream} upstream, ${closure.counts.delta_plugins} Delta plugins, ${closure.counts.delta_extensions} Delta extensions), ${closure.counts.external_dependencies} external dependencies`)
}
