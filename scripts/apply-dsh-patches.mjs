/**
 * Apply manifest-bound DSH policies and versioned patches into a new staging packages root.
 * Usage: node scripts/apply-dsh-patches.mjs --source <node_modules> --output <new-staging-node_modules> [--patches <dir>]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assertRequiredRules, evaluatePatchRule, hash } from './dsh-patch-rules.mjs'

const args = process.argv.slice(2)
function option(name) {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
  return value
}
function required(name) {
  const value = option(name)
  if (!value) throw new Error(`Missing ${name}`)
  return value
}
function safeRelative(file) {
  const segments = typeof file === 'string' ? file.replaceAll('\\', '/').split('/') : []
  if (typeof file !== 'string' || file.length === 0 || file.includes('\0') || isAbsolute(file)
    || segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.includes(':'))) {
    throw new Error(`Unsafe patch path: ${file}`)
  }
  return segments.join('/')
}

const lock = JSON.parse(readFileSync(option('--lock') ?? 'engine/lock.json', 'utf8'))
const version = option('--version') ?? lock.engine.version
if (version !== lock.engine.version || lock.engine.ref !== `dsh-v${version}`) throw new Error('Patch version does not match engine lock')
const sourceRoot = resolve(required('--source'))
const outputRoot = resolve(required('--output'))
const patchesDir = resolve(option('--patches') ?? `engine/dsh-patches/${version}`)
if (existsSync(outputRoot)) throw new Error(`Output already exists: ${outputRoot}`)

const manifestRaw = readFileSync(join(patchesDir, 'manifest.json'))
const manifest = JSON.parse(manifestRaw)
if (manifest.schema_version !== 1 || manifest.version !== version || manifest.engine !== lock.engine.ref) throw new Error('Patch manifest identity mismatch')
if (!Array.isArray(manifest.patches) || manifest.patches.length === 0) throw new Error('Patch manifest has no patches')

const validated = []
const seenIds = new Set()
const seenTargets = new Set()
const ruleReports = []
let previousOrder = 0
for (const entry of manifest.patches) {
  const patchRaw = readFileSync(join(patchesDir, safeRelative(entry.file)))
  if (hash(patchRaw) !== entry.sha256) throw new Error(`Patch digest mismatch: ${entry.file}`)
  const patch = JSON.parse(patchRaw)
  if (patch.patch_id !== entry.patch_id || patch.order !== entry.order || patch.target !== entry.target || patch.version !== entry.target_version) throw new Error(`Patch manifest record mismatch: ${entry.file}`)
  if (patch.version !== version || patch.order <= previousOrder || seenIds.has(patch.patch_id)) throw new Error(`Patch ordering/identity mismatch: ${entry.file}`)
  previousOrder = patch.order
  seenIds.add(patch.patch_id)
  if (typeof patch.reason !== 'string' || !patch.reason.trim()) throw new Error(`Patch reason missing: ${patch.patch_id}`)
  const target = safeRelative(patch.target)
  if (target !== safeRelative(entry.target)) throw new Error(`Unsafe or mismatched patch target: ${entry.target}`)
  if (seenTargets.has(target)) throw new Error(`Duplicate patch target: ${target}`)
  seenTargets.add(target)
  const packageDir = target.replaceAll('/', sep)
  const sourcePackage = join(sourceRoot, packageDir)
  if (Object.hasOwn(patch, 'rule_id')) {
    const { report, files } = evaluatePatchRule(patch, sourceRoot, version)
    ruleReports.push(report)
    if (report.status === 'APPLIED' || report.status === 'ALREADY_SATISFIED') {
      validated.push({ patch, packageDir, sourcePackage, files })
    }
    continue
  }
  const sourcePackageJson = JSON.parse(readFileSync(join(sourcePackage, 'package.json'), 'utf8'))
  if (sourcePackageJson.name !== patch.target || sourcePackageJson.version !== version) throw new Error(`Target package identity mismatch: ${patch.target}`)
  const files = []
  for (const fileEntry of patch.files) {
    const file = safeRelative(fileEntry.path)
    const sourceFile = join(sourcePackage, file)
    const before = readFileSync(sourceFile)
    if (hash(before) !== fileEntry.baseline_sha256) throw new Error(`Baseline digest mismatch: ${patch.target}/${file}`)
    let text = before.toString('utf8')
    for (const item of fileEntry.edits) {
      if (typeof item.find !== 'string' || item.find.length === 0 || typeof item.replace !== 'string') throw new Error(`Invalid edit: ${patch.target}/${file}`)
      const parts = text.split(item.find)
      if (parts.length - 1 !== 1) throw new Error(`Expected exactly one edit match in ${patch.target}/${file}, got ${parts.length - 1}`)
      text = parts.join(item.replace)
    }
    const after = Buffer.from(text, 'utf8')
    if (hash(after) !== fileEntry.patched_sha256) throw new Error(`Patched digest mismatch: ${patch.target}/${file}`)
    for (const forbidden of patch.absent_after ?? []) {
      if (text.includes(forbidden)) throw new Error(`Forbidden token remains in ${patch.target}/${file}: ${forbidden}`)
    }
    files.push({ file, source: sourceFile, bytes: after, before: hash(before), after: hash(after) })
  }
  validated.push({ patch, packageDir, sourcePackage, files })
}

if (ruleReports.some(rule => rule.status === 'FAILED')) {
  console.log(JSON.stringify({ schema_version: 1, status: 'FAILED', engine: lock.engine.ref,
    version, patches: [], rules: ruleReports }, null, 2))
  process.exit(1)
}

assertRequiredRules(lock, new Set(ruleReports.map(rule => rule.rule_id)))
mkdirSync(dirname(outputRoot), { recursive: true })
const staging = `${outputRoot}.tmp-${process.pid}`
try {
  for (const item of validated) {
    const targetPackage = join(staging, item.packageDir)
    mkdirSync(dirname(targetPackage), { recursive: true })
    cpSync(item.sourcePackage, targetPackage, { recursive: true, errorOnExist: true, force: false })
    for (const file of item.files) writeFileSync(join(targetPackage, file.file), file.bytes)
  }
  renameSync(staging, outputRoot)
} catch (error) {
  rmSync(staging, { recursive: true, force: true })
  throw error
}
const report = {
  schema_version: 1,
  status: 'PASS',
  rules: ruleReports,
  engine: lock.engine.ref,
  version,
  patches: validated.map(item => ({
    patch_id: item.patch.patch_id,
    order: item.patch.order,
    target: item.patch.target,
    files: item.files.map(file => ({ path: `${item.patch.target}/${file.file}`, baseline_sha256: file.before, patched_sha256: file.after }))
  }))
}
console.log(JSON.stringify(report, null, 2))
