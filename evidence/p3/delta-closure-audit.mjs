/**
 * Reproducible read-only dependency-closure and four-category disposal audit.
 *
 * Compares the current product tree against the trusted engine/dsh mirror at
 * the locked upstream commit, builds the production dependency closure from
 * the shipped entries, and classifies every workspace package into:
 *   - delta-owned: Delta product/app/plugin source
 *   - necessary-adaptation: upstream package carrying Delta modifications
 *   - upstream-reuse: upstream package used as-is
 *   - documented-on-demand: optional/build/test/SDK/native role outside default closure
 *   - invalid-legacy: no production path, no documented role, zero source references
 *
 * Usage: node evidence/p3/delta-closure-audit.mjs [--write]
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const WRITE = process.argv.includes('--write')
const MIRROR = 'origin/engine/dsh'
const ENTRIES = [
  '@deepseek-ai/dsh',
  '@deepseek-ai/dsh-desktop',
  '@deepseek-ai/dsh-desktop-host',
  '@deepseek-ai/dsh-web-frontend',
  '@delta/browser-use',
  '@delta/computer-use',
  '@delta/forge',
  '@delta/memory',
  '@delta/product-brand',
  '@delta/research',
  '@delta/worktree',
  '@deepseek-ai/dsh-tool-office',
]
const PROD_SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies']

function git(args, maxBuffer = 64 * 1024 * 1024) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer })
}

const localFiles = git(['ls-files', '-s']).split('\n').filter(Boolean).map(line => {
  const [meta, ...rest] = line.split('\t')
  return { sha: meta.split(' ')[1], path: rest.join('\t') }
})
const mirrorFiles = new Map(git(['ls-tree', '-r', MIRROR]).split('\n').filter(Boolean).map(line => {
  const [meta, ...rest] = line.split('\t')
  return [rest.join('\t'), meta.split(' ')[2]]
}))

const manifests = new Map()
for (const file of localFiles.filter(entry => entry.path.endsWith('/package.json'))) {
  if (!/^(packages|apps|vendor|native)\/.*\/package\.json$/u.test(file.path)) continue
  const json = JSON.parse(readFileSync(join(ROOT, file.path), 'utf8'))
  if (json.name) manifests.set(json.name, { dir: file.path.slice(0, -13), name: json.name, manifest: json })
}

/** Reachability from shipped product entries through production dependency sections. */
const closure = new Set()
const queue = ENTRIES.filter(name => manifests.has(name))
while (queue.length > 0) {
  const name = queue.shift()
  if (closure.has(name)) continue
  closure.add(name)
  const manifest = manifests.get(name).manifest
  for (const section of PROD_SECTIONS) {
    for (const dep of Object.keys(manifest[section] ?? {})) {
      if (manifests.has(dep) && !closure.has(dep)) queue.push(dep)
    }
  }
}

/** Longest-prefix ownership of one tracked file. */
function ownerOf(path) {
  let owner = null
  for (const entry of manifests.values()) {
    if (path.startsWith(`${entry.dir}/`) && (owner === null || entry.dir.length > owner.length)) owner = entry.dir
  }
  return owner
}

const fileStats = new Map()
const deltaOnlyByArea = {}
for (const file of localFiles) {
  if (!/^(packages|apps|vendor)\//u.test(file.path)) continue
  const owner = ownerOf(file.path)
  if (owner === null) continue
  const stats = fileStats.get(owner) ?? { identical: 0, adapted: 0, deltaOnly: 0 }
  const mirrorSha = mirrorFiles.get(file.path)
  if (mirrorSha === undefined) {
    stats.deltaOnly++
    const area = file.path.split('/').slice(0, 3).join('/')
    deltaOnlyByArea[area] = (deltaOnlyByArea[area] ?? 0) + 1
  } else if (mirrorSha === file.sha) stats.identical++
  else stats.adapted++
  fileStats.set(owner, stats)
}

const policy = readFileSync(join(ROOT, 'scripts/product-package-policy.ts'), 'utf8')
const lock = JSON.parse(readFileSync(join(ROOT, 'engine/lock.json'), 'utf8'))
const declaredLock = new Set([
  ...(lock.delta_extension_packages ?? []).flatMap(dir => [...manifests.values()].filter(m => m.dir === dir).map(m => m.name)),
  ...(lock.bundled_plugin_bundles ?? []).flatMap(dir => [...manifests.values()].filter(m => m.dir.startsWith(dir)).map(m => m.name)),
  ...(lock.delta_plugin_groups ?? []).flatMap(dir => [...manifests.values()].filter(m => m.dir.startsWith(dir)).map(m => m.name)),
])
const sourceTexts = localFiles
  .filter(entry => /^(packages|apps|vendor)\//u.test(entry.path) && /\.(?:ts|tsx|mts|cts|mjs|js|json|yml|yaml)$/u.test(entry.path))
  .map(entry => [entry.path, readFileSync(join(ROOT, entry.path), 'utf8')])

const categories = new Map()
for (const entry of manifests.values()) {
  const stats = fileStats.get(entry.dir) ?? { identical: 0, adapted: 0, deltaOnly: 0 }
  if (entry.dir.startsWith('packages/delta/') || entry.name.startsWith('@delta/')
    || entry.dir === 'packages/document/tool-office' || entry.dir.startsWith('apps/')) {
    categories.set(entry.name, 'delta-owned')
    continue
  }
  if (closure.has(entry.name)) {
    categories.set(entry.name, stats.adapted > 0 ? 'necessary-adaptation' : 'upstream-reuse')
    continue
  }
  const zeroSourceRefs = !sourceTexts.some(([path, text]) => path !== `${entry.dir}/package.json`
    && !path.startsWith(`${entry.dir}/`) && text.includes(entry.name))
  const documentedRole = policy.includes(entry.dir) || declaredLock.has(entry.name)
    || entry.dir.startsWith('native/') || entry.dir.startsWith('vendor/')
    || entry.name.startsWith('@fixture/') || entry.name.startsWith('@local/')
    || entry.dir.includes('/tests/fixtures/')
    || entry.dir.startsWith('packages/preset/agent-preset/skills/dsh-doc/templates/')
  if (zeroSourceRefs && !documentedRole) {
    categories.set(entry.name, 'invalid-legacy')
  } else {
    categories.set(entry.name, 'documented-on-demand')
  }
}

const counts = {}
for (const category of categories.values()) counts[category] = (counts[category] ?? 0) + 1
const totals = { identical: 0, adapted: 0, deltaOnly: 0 }
for (const stats of fileStats.values()) {
  totals.identical += stats.identical
  totals.adapted += stats.adapted
  totals.deltaOnly += stats.deltaOnly
}
const report = {
  schema_version: 1,
  mirror: MIRROR,
  entries: ENTRIES,
  workspace_manifests: manifests.size,
  production_closure: closure.size,
  file_comparison: totals,
  category_counts: counts,
  invalid_legacy: [...categories.entries()].filter(([, c]) => c === 'invalid-legacy').map(([name]) => name),
  delta_only_hotspots: Object.entries(deltaOnlyByArea).sort((a, b) => b[1] - a[1]).slice(0, 12),
  mixed_packages: [...manifests.values()].filter(m => {
    const s = fileStats.get(m.dir) ?? { identical: 0, adapted: 0 }
    return s.identical > 0 && s.adapted > 0
  }).length,
}
const serialized = `${JSON.stringify(report, null, 2)}\n`
if (WRITE) {
  writeFileSync(join(ROOT, 'evidence/p3/delta-closure-audit.json'), serialized, 'utf8')
  console.log('delta-closure-audit: wrote evidence/p3/delta-closure-audit.json')
} else {
  console.log(serialized.trim())
}
