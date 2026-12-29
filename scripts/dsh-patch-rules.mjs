import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const catalog = JSON.parse(readFileSync(new URL('../engine/dsh-patches/rules.json', import.meta.url), 'utf8'))
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const rules = new Map(catalog.rules.map(rule => [rule.rule_id, rule]))
if (catalog.schema_version !== 1 || rules.size !== catalog.rules.length) {
  throw new Error('Invalid DSH patch rule catalog')
}

export function assertRequiredRules(lock, usedRules) {
  if (lock.engine.repository !== 'https://github.com/deepseek-ai/deepseek-harness') return
  const missing = catalog.rules.filter(rule => rule.scope === 'strict-runtime' && !usedRules.has(rule.rule_id))
  if (missing.length) throw new Error(`Missing required DSH patch rules: ${missing.map(rule => rule.rule_id).join(', ')}`)
}

export function patchRule(patch) {
  const rule = rules.get(patch.rule_id)
  if (!rule || rule.files.length === 0 || rule.target !== patch.target || hash(JSON.stringify(rule)) !== patch.rule_sha256
    || JSON.stringify(rule.files.map(file => file.path)) !== JSON.stringify(patch.files.map(file => file.path))
    || patch.files.some(file => Object.hasOwn(file, 'edits'))) {
    throw new Error(`Patch rule binding mismatch: ${patch.rule_id}`)
  }
  return rule
}

function count(text, anchor) {
  if (typeof anchor !== 'string' || anchor.length === 0) throw new Error('Invalid empty patch rule anchor')
  let matches = 0
  for (let index = text.indexOf(anchor); index !== -1; index = text.indexOf(anchor, index + 1)) matches++
  return matches
}

export function applyRuleFile(rule, file, before, version) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(before)
  const label = `${rule.target}/${file.path}`
  for (const anchor of file.required ?? []) {
    if (count(text, anchor) !== 1) throw new Error(`${label}: expected one structural anchor`)
  }
  const forbidden = [...rule.absent_after, ...(file.absent_after ?? [])].map(token => token.toLowerCase())
  const requiredAfter = file.required_after ?? []
  if (file.edits.length === 0 || forbidden.length + requiredAfter.length === 0) {
    throw new Error(`${label}: rule needs edits and verifiable postconditions`)
  }
  const satisfied = candidate => {
    const folded = candidate.toLowerCase()
    return forbidden.every(token => !folded.includes(token))
      && requiredAfter.every(anchor => count(candidate, anchor) === 1)
  }

  const render = template => template.split('{{version}}').join(version)
  const edits = file.edits.map(({ find, replace }) => ({ find: render(find), replace: render(replace) }))
  const counts = edits.map(edit => count(text, edit.find))
  // Presence of an old anchor always requires an exact, complete edit set for this file.
  if (counts.every(matches => matches === 0) && satisfied(text)) {
    return { status: 'ALREADY_SATISFIED', bytes: before, matches: counts }
  }
  if (counts.some(matches => matches !== 1)) {
    const error = new Error(`${label}: edit anchor counts [${counts.join(', ')}], expected one each`)
    error.matches = counts
    throw error
  }
  let output = text
  for (const edit of edits) {
    if (count(output, edit.find) !== 1) throw new Error(`${label}: edit anchors overlap`)
    output = output.replace(edit.find, () => edit.replace)
  }
  if (file.removed_manifest_entries) {
    const expected = JSON.parse(text)
    for (const [section, dependencies] of Object.entries(file.removed_manifest_entries)) {
      for (const dependency of dependencies) {
        if (expected[section]?.[dependency] !== version) {
          throw new Error(`${label}: unexpected dependency location or version: ${section}/${dependency}`)
        }
        delete expected[section][dependency]
      }
    }
    if (JSON.stringify(JSON.parse(output)) !== JSON.stringify(expected)) {
      throw new Error(`${label}: dependency edits changed unrelated manifest data`)
    }
  }
  if (!satisfied(output) || edits.some(edit => output.includes(edit.find))
    || (file.required ?? []).some(anchor => count(output, anchor) !== 1)) {
    throw new Error(`${label}: result or idempotence verification failed`)
  }
  return { status: 'APPLIED', bytes: Buffer.from(output), matches: counts }
}

function readRuleFile(packageRoot, relativePath) {
  let path = packageRoot
  for (const part of relativePath.split('/')) {
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink()) throw new Error(`Rule target traverses a symlink: ${relativePath}`)
  }
  if (!lstatSync(path).isFile()) throw new Error(`Rule target is not a regular file: ${relativePath}`)
  return readFileSync(path)
}

export function evaluatePatchRule(patch, sourceRoot, version, { verifyDigests = true, scope = 'strict-runtime' } = {}) {
  const report = {
    rule_id: patch.rule_id, rule_sha256: patch.rule_sha256, target: patch.target, scope, version, files: [],
  }
  const files = []
  try {
    const rule = patchRule(patch)
    if (scope === 'upstream-source-audit') {
      return { report: { ...report, status: 'NOT_APPLICABLE', required_scope: rule.scope }, files }
    }
    if (scope !== rule.scope) throw new Error(`Unrecognized patch rule scope: ${scope}`)
    const packageRoot = join(sourceRoot, rule.target)
    const manifestBytes = readRuleFile(sourceRoot, `${rule.target}/package.json`)
    report.package_manifest_sha256 = hash(manifestBytes)
    const manifest = JSON.parse(manifestBytes)
    if (manifest.name !== rule.target || manifest.version !== version
      || rule.package_requirements.some(({ path, equals }) =>
        path.reduce((value, key) => value?.[key], manifest) !== equals)) {
      throw new Error(`Rule target package identity or layout mismatch: ${rule.target}`)
    }
    for (const [index, file] of rule.files.entries()) {
      const receipt = { path: `${rule.target}/${file.path}`, status: 'FAILED' }
      report.files.push(receipt)
      const before = readRuleFile(packageRoot, file.path)
      receipt.baseline_sha256 = hash(before)
      if (verifyDigests && receipt.baseline_sha256 !== patch.files[index].baseline_sha256) {
        throw new Error(`Baseline digest mismatch: ${receipt.path}`)
      }
      const result = applyRuleFile(rule, file, before, version)
      receipt.patched_sha256 = hash(result.bytes)
      receipt.matches = result.matches
      if (verifyDigests && receipt.patched_sha256 !== patch.files[index].patched_sha256) {
        throw new Error(`Patched digest mismatch: ${receipt.path}`)
      }
      if (file.path === 'package.json') JSON.parse(result.bytes)
      receipt.status = result.status
      files.push({ file: file.path, bytes: result.bytes, before: receipt.baseline_sha256, after: receipt.patched_sha256 })
    }
    report.status = report.files.some(file => file.status === 'APPLIED') ? 'APPLIED' : 'ALREADY_SATISFIED'
    return { report, files }
  } catch (error) {
    report.status = 'FAILED'
    if (error.matches) report.files.at(-1).matches = error.matches
    report.error = error.code === 'ENOENT' ? 'Required rule file is missing' : error.message
    return { report, files: [] }
  }
}
