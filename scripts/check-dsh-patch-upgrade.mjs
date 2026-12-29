/**
 * Plan or generate the next versioned DSH patch set from an older patch set and a new source tree.
 * Re-evaluate shared rules and exact versioned edit anchors against the candidate source.
 * Record fresh file digests and report REBASE_REQUIRED when a policy or anchor fails.
 *
 * Usage: node scripts/check-dsh-patch-upgrade.mjs --source <new-node_modules> [--from <old-version>]
 *          [--to <current-lock-version>] [--from-dir <dir>] [--out-dir <dir>] [--lock <path>] [--write]
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { assertRequiredRules, evaluatePatchRule, hash } from './dsh-patch-rules.mjs'

const args = process.argv.slice(2)
function option(name, fallback) {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
  return value
}
function safeRelative(file) {
  if (typeof file !== 'string' || file.length === 0 || isAbsolute(file) || file.split('/').includes('..')) {
    throw new Error(`Unsafe patch path: ${file}`)
  }
  return file
}
function adaptVersion(value, from, to) {
  return typeof value === 'string' ? value.split(from).join(to) : value
}
function adaptMetadata(value, from, to) {
  if (typeof value === 'string') return adaptVersion(value, from, to)
  if (Array.isArray(value)) return value.map(item => adaptMetadata(item, from, to))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, adaptMetadata(item, from, to)]))
  }
  return value
}

const lockPath = resolve(option('--lock', 'engine/lock.json'))
const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
const toVersion = option('--to', lock.engine.version)
if (toVersion !== lock.engine.version || lock.engine.ref !== `dsh-v${toVersion}`) {
  throw new Error(`Target version ${toVersion} does not match engine lock ${lock.engine.version}`)
}
if (!args.includes('--source')) throw new Error('Missing --source <new node_modules>')
const sourceRoot = resolve(option('--source'))
const patchRoot = resolve(option('--patches-root', 'engine/dsh-patches'))
const fromVersion = option('--from')
const fromDir = option('--from-dir') ? resolve(option('--from-dir')) : fromVersion ? join(patchRoot, fromVersion) : null
if (!fromDir || !existsSync(join(fromDir, 'manifest.json'))) {
  throw new Error('Specify --from <old-version> or --from-dir <dir> with a manifest.json')
}
const oldManifest = JSON.parse(readFileSync(join(fromDir, 'manifest.json'), 'utf8'))
if (oldManifest.schema_version !== 1 || !Array.isArray(oldManifest.patches) || oldManifest.patches.length === 0) {
  throw new Error('Old patch manifest is invalid')
}
if (oldManifest.version === toVersion) {
  throw new Error('Source and target versions are identical; update the engine lock before rebasing patches')
}
const write = args.includes('--write')
const outDir = resolve(option('--out-dir', join(patchRoot, toVersion)))

const report = {
  schema_version: 1,
  from: oldManifest.version,
  to: toVersion,
  source: sourceRoot,
  candidate_commit: lock.engine.commit ?? null,
  candidate_artifact_digest: lock.source?.tarball_integrity ?? null,
  status: 'PASS',
  rebasable: [],
  rules: [],
  manual: [],
  written: null,
}
const newPatches = []
const usedFiles = new Set()
for (const entry of oldManifest.patches) {
  const oldFile = safeRelative(entry.file)
  if (usedFiles.has(oldFile)) throw new Error(`Duplicate old patch file: ${oldFile}`)
  usedFiles.add(oldFile)
  const oldPatchRaw = readFileSync(join(fromDir, oldFile))
  if (hash(oldPatchRaw) !== entry.sha256) throw new Error(`Old patch digest mismatch: ${oldFile}`)
  const oldPatch = JSON.parse(oldPatchRaw)
  if (oldPatch.patch_id !== entry.patch_id || oldPatch.order !== entry.order || oldPatch.target !== entry.target
    || oldPatch.version !== oldManifest.version || entry.target_version !== oldManifest.version) {
    throw new Error(`Old patch manifest record mismatch: ${oldFile}`)
  }
  const patchId = adaptVersion(oldPatch.patch_id, oldManifest.version, toVersion)
  if (patchId === oldPatch.patch_id) throw new Error(`Old patch id does not carry version ${oldManifest.version}: ${oldPatch.patch_id}`)
  const itemReport = { patch_id: patchId, order: oldPatch.order, target: oldPatch.target, files: [] }
  if (Object.hasOwn(oldPatch, 'rule_id')) {
    const { report: ruleReport, files } = evaluatePatchRule(oldPatch, sourceRoot, toVersion, { verifyDigests: false })
    report.rules.push(ruleReport)
    if (ruleReport.status !== 'APPLIED' && ruleReport.status !== 'ALREADY_SATISFIED') {
      report.manual.push(`${oldPatch.rule_id}: ${ruleReport.error ?? ruleReport.status}`)
      continue
    }
    const receipts = files.map(file => ({
      path: file.file,
      baseline_sha256: file.before,
      patched_sha256: file.after,
    }))
    report.rebasable.push({ ...itemReport, files: receipts })
    newPatches.push({ ...oldPatch, patch_id: patchId, version: toVersion, files: receipts })
    continue
  }
  const patchProblems = []
  const targetPackageJson = join(sourceRoot, oldPatch.target, 'package.json')
  if (!existsSync(targetPackageJson)) {
    patchProblems.push(`${oldPatch.target}: target package missing`)
  } else {
    const packageJson = JSON.parse(readFileSync(targetPackageJson, 'utf8'))
    if (packageJson.name !== oldPatch.target) patchProblems.push(`${oldPatch.target}: package name mismatch (${packageJson.name})`)
    if (packageJson.version !== toVersion) patchProblems.push(`${oldPatch.target}: package version ${packageJson.version} != ${toVersion}`)
  }
  const newFiles = []
  for (const fileEntry of oldPatch.files) {
    const relativeFile = safeRelative(fileEntry.path)
    const sourceFile = join(sourceRoot, oldPatch.target, relativeFile)
    if (!existsSync(sourceFile)) {
      patchProblems.push(`${oldPatch.target}/${relativeFile}: source file missing`)
      continue
    }
    const baseline = readFileSync(sourceFile)
    let text = baseline.toString('utf8')
    const newEdits = []
    for (let editIndex = 0; editIndex < fileEntry.edits.length; editIndex++) {
      const edit = fileEntry.edits[editIndex]
      let find = edit.find
      let replace = edit.replace
      let count = text.split(find).length - 1
      if (count === 0 && find.includes(oldManifest.version)) {
        const adapted = find.split(oldManifest.version).join(toVersion)
        const adaptedCount = text.split(adapted).length - 1
        if (adaptedCount === 1) {
          find = adapted
          if (replace.includes(oldManifest.version)) replace = replace.split(oldManifest.version).join(toVersion)
          count = adaptedCount
        }
      }
      if (count !== 1) {
        patchProblems.push(`${oldPatch.target}/${relativeFile} edit#${editIndex + 1}: anchor count ${count}`)
        continue
      }
      text = text.replace(find, () => replace)
      newEdits.push({ file: relativeFile, find, replace })
    }
    if (newEdits.length !== fileEntry.edits.length) continue
    for (const forbidden of oldPatch.absent_after ?? []) {
      if (text.includes(forbidden)) {
        patchProblems.push(`${oldPatch.target}/${relativeFile}: forbidden token ${forbidden} remains`)
      }
    }
    const patched = Buffer.from(text, 'utf8')
    newFiles.push({
      path: relativeFile,
      baseline_sha256: hash(baseline),
      patched_sha256: hash(patched),
      edits: newEdits,
    })
    itemReport.files.push({
      path: relativeFile,
      baseline_sha256: hash(baseline),
      patched_sha256: hash(patched),
      edits: newEdits.length,
    })
  }
  if (newFiles.length !== oldPatch.files.length) {
    patchProblems.push(`${oldPatch.target}: only ${newFiles.length}/${oldPatch.files.length} files rebased`)
  }
  if (patchProblems.length > 0) {
    report.manual.push(...patchProblems)
    continue
  }
  report.rebasable.push(itemReport)
  const adapted = adaptMetadata({
    reason: oldPatch.reason,
    risk: oldPatch.risk,
    impact: oldPatch.impact,
    upstream_status: oldPatch.upstream_status,
    exit_condition: oldPatch.exit_condition,
    tests: oldPatch.tests,
    absent_after: oldPatch.absent_after ?? [],
  }, oldManifest.version, toVersion)
  newPatches.push({
    schema_version: 1,
    patch_id: patchId,
    order: oldPatch.order,
    target: oldPatch.target,
    version: toVersion,
    ...adapted,
    files: newFiles,
  })
}
try {
  assertRequiredRules(lock, new Set(report.rules.map(rule => rule.rule_id)))
} catch (error) {
  report.manual.push(error.message)
}
if (report.manual.length > 0) report.status = 'REBASE_REQUIRED'

if (report.status === 'PASS' && write) {
  if (existsSync(outDir)) throw new Error(`Output patch directory already exists: ${outDir}`)
  const fileNames = new Set()
  const manifestPatches = []
  const staged = `${outDir}.tmp-${process.pid}`
  try {
    mkdirSync(dirname(outDir), { recursive: true })
    mkdirSync(staged)
    for (let index = 0; index < newPatches.length; index++) {
      const patch = newPatches[index]
      const oldFile = safeRelative(oldManifest.patches[index].file)
      if (oldFile === 'manifest.json' || fileNames.has(oldFile)) throw new Error(`Invalid generated patch file name: ${oldFile}`)
      fileNames.add(oldFile)
      const text = `${JSON.stringify(patch, null, 2)}\n`
      writeFileSync(join(staged, oldFile), text)
      manifestPatches.push({
        order: patch.order,
        patch_id: patch.patch_id,
        file: oldFile,
        sha256: hash(text),
        target: patch.target,
        target_version: patch.version,
      })
    }
    const manifest = {
      schema_version: 1,
      engine: lock.engine.ref,
      version: toVersion,
      rebased_from: oldManifest.version,
      patches: manifestPatches,
    }
    writeFileSync(join(staged, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    renameSync(staged, outDir)
    report.written = outDir
  } catch (error) {
    rmSync(staged, { recursive: true, force: true })
    throw error
  }
}

console.log(JSON.stringify(report, null, 2))
if (report.status !== 'PASS') process.exit(1)
