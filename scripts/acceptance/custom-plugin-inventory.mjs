/**
 * P0 read-only inventory for the internal-plugin architecture refactor.
 *
 * Walks the tracked workspace, records the package/subsystem surface, lock
 * files, packaging entry points, plugin compatibility matrix, A2A coverage and
 * the owning classification of every group, then compares the result with the
 * frozen baseline in custom-plugin-inventory.json. `--write` regenerates the
 * baseline; without it any drift fails the command, so later phases must
 * update the baseline deliberately.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const BASELINE_PATH = join(ROOT, 'scripts', 'acceptance', 'custom-plugin-inventory.json')
const WRITE = process.argv.includes('--write')

/** Stable SHA-256 of one file's bytes. */
function fileDigest(path) {
  return `sha256:${createHash('sha256').update(readFileSync(join(ROOT, path))).digest('hex')}`
}

/** Tracked repository files, forward-slashed. */
function trackedFiles() {
  return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map(file => file.replace(/\\/g, '/'))
}

/** One workspace package directory with its manifest facts. */
function readPackage(path) {
  const manifest = JSON.parse(readFileSync(join(ROOT, path, 'package.json'), 'utf8'))
  return { path, name: manifest.name, version: manifest.version ?? '' }
}

/** Every workspace member grouped by area/group. */
function workspacePackages() {
  const groups = new Map()
  const addGroup = group => {
    if (!groups.has(group)) groups.set(group, [])
    return groups.get(group)
  }
  for (const area of ['packages', 'apps', 'vendor']) {
    const areaDir = join(ROOT, area)
    if (!existsSync(areaDir)) continue
    for (const entry of readdirSync(areaDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (area === 'apps' || area === 'vendor') {
        addGroup(`${area}/${entry.name}`).push(readPackage(`${area}/${entry.name}`))
        continue
      }
      const groupDir = join(areaDir, entry.name)
      for (const member of readdirSync(groupDir, { withFileTypes: true })) {
        if (!member.isDirectory()) continue
        const path = `${area}/${entry.name}/${member.name}`
        if (!existsSync(join(ROOT, path, 'package.json'))) continue
        addGroup(`${area}/${entry.name}`).push(readPackage(path))
      }
    }
  }
  const sorted = new Map([...groups.entries()].sort(([one], [other]) => one.localeCompare(other)))
  for (const members of sorted.values()) members.sort((one, other) => one.path.localeCompare(other.path))
  return sorted
}

/** Package paths of subsystems named by group or package path. */
function selectPackages(groups, prefixes) {
  return [...groups.entries()]
    .filter(([group]) => prefixes.some(prefix => group === prefix || group.startsWith(`${prefix}/`)))
    .flatMap(([, members]) => members.map(member => member.path))
    .sort()
}

/** Tracked files under one directory prefix. */
function filesUnder(files, prefix) {
  return files.filter(file => file === prefix || file.startsWith(`${prefix}/`))
}

/**
 * Frozen ownership classification: every area/group belongs to exactly one
 * category. own = Delta-specific implementation, reuse = upstream code used
 * as-is, minimal-patch = upstream code carrying a bounded local change,
 * replacement-scheduled = kept for reference until P7 removes it.
 */
const CLASSIFICATION = [
  {
    category: 'own',
    rationale: 'Delta product packages: office tooling, Delta-owned adapters, product brand, memory, forge, worktree and workflow stack.',
    evidence: ['delta-tasks.json G72 notes', 'packages/delta', 'packages/document'],
    groups: [
      'packages/delta', 'packages/document', 'packages/browser-use', 'packages/computer-use',
      'packages/workflow',
    ],
  },
  {
    category: 'minimal-patch',
    rationale: 'Vendored Cordis runtime packages pinned at 1.x/3.x/4.x alpha versions with a manifest-guarded patch surface.',
    evidence: ['vendor/README.md', 'lefthook.yml vendor manifest guard'],
    groups: ['vendor'],
  },
  {
    category: 'reuse',
    rationale: 'Remaining workspace groups are the imported DSH product and client packages consumed through their public interfaces.',
    evidence: ['upstream.lock.json deltaImport', 'docs/delta/DELTA_FIRST_IMPORT_BASELINE.md'],
    groups: ['*'],
  },
]

/** Subsystem groups the refactor instruction names explicitly. */
const SUBSYSTEM_PREFIXES = {
  office: ['packages/document'],
  mcp: ['packages/mcp'],
  skills: ['packages/skill'],
  plugin_host: [
    'packages/boot/app-boot', 'packages/boot/plugin-manager', 'packages/boot/plugin-market',
    'packages/extensions', 'packages/host/plugin-inventory',
  ],
  workflow: ['packages/workflow'],
  delta_owned: ['packages/delta'],
  vendor: ['vendor'],
}

const files = trackedFiles()
const groups = workspacePackages()
const packagesTotal = [...groups.values()].reduce((total, members) => total + members.length, 0)
const vendorGroupCount = [...groups.keys()].filter(group => group.startsWith('vendor/')).length

// A2A: a package or source hit would mean the standard protocol has an
// implementation; the inventory records the actual state instead of claiming it.
const A2A_PATTERN = /\b(?:a2a|agent2agent|agent-to-agent)\b/iu
const a2aPackageNames = [...groups.values()].flat()
  .filter(member => A2A_PATTERN.test(member.name))
  .map(member => member.path)
const a2aSourceHits = files
  .filter(file => /^(?:packages|apps)\//u.test(file) && /\.(?:ts|tsx|mts|cts|mjs|json)$/u.test(file))
  .filter(file => {
    const text = readFileSync(join(ROOT, file), 'utf8')
    return A2A_PATTERN.test(text)
  })
const a2a = {
  package_paths: a2aPackageNames,
  source_hits: a2aSourceHits,
  status: a2aPackageNames.length === 0 && a2aSourceHits.length === 0 ? 'absent' : 'present',
}

const upstream = JSON.parse(readFileSync(join(ROOT, 'upstream.lock.json'), 'utf8'))
const releaseManifest = JSON.parse(readFileSync(join(ROOT, '.github', 'release.manifest.json'), 'utf8'))
const portableScript = readFileSync(join(ROOT, 'apps', 'desktop', 'scripts', 'package-delta-portable.mjs'), 'utf8')
const packagingMarks = {
  packs_local_packages: portableScript.includes("'pack Delta runtime packages'"),
  packs_vendor_family: portableScript.includes("'--family', 'vendor'"),
  packs_primary_runtime: portableScript.includes("'prepare runtime'"),
  embeds_update_feed_guard: portableScript.includes('automatic update feed must not be embedded'),
}
const matrixPath = 'docs/delta/DELTA_NATIVE_PLUGIN_MATRIX.json'

const inventory = {
  schema_version: 1,
  generated_by: 'scripts/acceptance/custom-plugin-inventory.mjs',
  base: {
    repository: upstream.upstream.repository.startsWith('https://github.com/')
      ? 'fongap-labs/delta'
      : 'unknown',
    target_branch: 'custom',
    archive_tag: 'archive/custom-monorepo-legacy',
    archive_target: '8b9a195e4c439398eaccd138d8be20751561bd0b',
    upstream_repository: upstream.upstream.repository,
    upstream_commit: upstream.upstream.commit,
  },
  platform_scope: {
    release: releaseManifest.builds.map(build => `${build.packaging.platform}-${build.packaging.arch}`),
    development: ['win32', 'linux'],
  },
  workspace: {
    packages: packagesTotal,
    groups: Object.fromEntries([...groups.entries()].map(([group, members]) => [group, members.length])),
  },
  subsystems: Object.fromEntries(Object.entries(SUBSYSTEM_PREFIXES)
    .map(([name, prefixes]) => [name, selectPackages(groups, prefixes)])),
  office_python_engines: filesUnder(files, 'packages/document/tool-office/python'),
  office_tests: filesUnder(files, 'packages/document/tool-office/tests'),
  a2a,
  lock_files: ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'upstream.lock.json', '.node-version']
    .map(path => ({ path, digest: fileDigest(path) })),
  upstream_import: {
    allowedPackages: upstream.deltaImport.allowedPackages,
    excludedExperimentalPackages: upstream.deltaImport.excludedExperimentalPackages,
    initialImportCommit: upstream.deltaImport.initialImportCommit,
  },
  packaging: {
    release_key: releaseManifest.release_key,
    target_repository: releaseManifest.target_repository,
    builds: releaseManifest.builds.map(build => build.id),
    marks: packagingMarks,
  },
  compatibility: {
    native_plugin_matrix: existsSync(join(ROOT, matrixPath))
      ? { path: matrixPath, digest: fileDigest(matrixPath) }
      : null,
  },
  classification: CLASSIFICATION.map(entry => ({
    category: entry.category,
    groups: entry.groups,
    rationale: entry.rationale,
    evidence: entry.evidence,
  })),
}

// Every group must be classified by exactly one entry; '*' is the catch-all
// for groups no explicit entry names.
for (const group of groups.keys()) {
  const explicit = CLASSIFICATION.filter(entry =>
    entry.groups.some(scope => scope !== '*' && (group === scope || group.startsWith(`${scope}/`))))
  const catchAll = CLASSIFICATION.filter(entry => entry.groups.includes('*'))
  const matches = explicit.length > 0 ? explicit : catchAll
  if (matches.length !== 1) throw new Error(`group ${group} is matched by ${matches.length} classification entries`)
}
// Required subsystems must exist before the refactor starts.
const required = {
  'packages/document/tool-office': 1,
  'packages/mcp/mcp-client': 1,
  'packages/skill/skill': 1,
  'packages/boot/plugin-manager': 1,
}
for (const [path, minimum] of Object.entries(required)) {
  const count = [...groups.values()].flat().filter(member => member.path === path).length
  if (count < minimum) throw new Error(`required package missing: ${path}`)
}
if (vendorGroupCount !== 8) throw new Error('vendor package count changed unexpectedly')
if (!Object.values(packagingMarks).every(Boolean)) throw new Error('packaging entry points no longer match the recorded shape')
if (inventory.office_python_engines.length !== 6) throw new Error('office Python engine set changed unexpectedly')

const serialized = `${JSON.stringify(inventory, null, 2)}\n`
if (WRITE) {
  writeFileSync(BASELINE_PATH, serialized)
  console.log(`custom-plugin-inventory: wrote ${BASELINE_PATH}`)
} else {
  const baseline = readFileSync(BASELINE_PATH, 'utf8')
  if (baseline !== serialized) {
    console.error('custom-plugin-inventory: repository differs from the frozen P0 baseline')
    console.error('Run `node scripts/acceptance/custom-plugin-inventory.mjs --write` only when the drift is intended.')
    process.exit(1)
  }
  console.log(`custom-plugin-inventory: ${packagesTotal} packages in ${groups.size} groups match the frozen baseline`)
  console.log(`custom-plugin-inventory: a2a=${a2a.status}, office engines=${inventory.office_python_engines.length}, vendor=${vendorGroupCount}`)
}
