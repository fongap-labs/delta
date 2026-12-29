/**
 * C4 authoritative cut-rule integrity audit (read-only).
 *
 * Verifies that the inherited rules form a complete, non-duplicated,
 * single-source cut contract with no weakened privacy exclusions.
 * Usage: node evidence/c4/c4-cut-rules-audit.mjs [--write]
 */
import { readRuntimeInputs } from '../../scripts/runtime-inputs.mjs'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const WRITE = process.argv.includes('--write')
const lock = readRuntimeInputs('engine/lock.json')
const upstream = JSON.parse(readFileSync('upstream.lock.json', 'utf8'))
const decisions = JSON.parse(readFileSync('engine/upstream-decisions.json', 'utf8'))
const VALID = new Set(['KEEP', 'UPDATE', 'RESTORE', 'ADOPT', 'ADAPT', 'REPLACE', 'DEFER', 'REJECT', 'REMOVE'])
const PRIVACY = /liveshare|anonymous-user-id|product-analytics|message-feedback/i
const TELEMETRY = /telemetry/i

// Single authority by configured path and role; all other files are checked by structure.
const AUTHORITY_SOURCES = new Set([
  'engine/upstream-decisions.json',
  'upstream.lock.json',
  'docs/delta/DELTA_EXPERIMENTAL_EXCLUSIONS.md',
])
// Explicitly classified audit/report artifacts, not a blanket evidence-directory exclusion.
const KNOWN_NON_AUTHORITY = new Set([
  'evidence/c4/C4-cut-rules-integrity.md',
  'evidence/c4/c4-cut-rules-audit.json',
  'evidence/c4/c4-cut-rules-audit.mjs',
  'evidence/c4/C4-cut-plan-gap.md',
  'evidence/c4/c4-cut-plan.json',
  'evidence/c4/c4-cut-plan.mjs',
])
const RULE_NAME = /decisions|exclusions|cut-rules/i
const DECISION_ROW = /^\|\s*[@\w./-]+\s*\|\s*(KEEP|DEFER|REJECT|REMOVE|UPDATE|RESTORE|ADOPT|ADAPT|REPLACE)\s*\|/

function isParallelDecisionSource(file, text) {
  if (file.endsWith('.json')) {
    let parsed
    try { parsed = JSON.parse(text) } catch { return false }
    if (!parsed || typeof parsed !== 'object') return false
    const entries = parsed.decisions
    if (entries && typeof entries === 'object' && !Array.isArray(entries)
      && Object.values(entries).some(item => item && typeof item === 'object' && VALID.has(item.decision))) return true
    if (parsed.upstreamTag && ('excludedExperimentalPackages' in parsed || 'privacy_rejects' in parsed)) return true
    return false
  }
  if (file.endsWith('.md')) {
    return text.split(/\r?\n/).filter(line => DECISION_ROW.test(line)).length >= 3
  }
  return false
}

const problems = []
if (lock.engine.ref !== `dsh-v${lock.engine.version}`) problems.push('engine ref/version mismatch')
if (!/^[0-9a-f]{40}$/.test(lock.engine.commit)) problems.push('engine commit is not a full SHA')
if (!/^sha256:[0-9a-f]{64}$/.test(lock.source?.tarball_integrity ?? '')) problems.push('tarball_integrity invalid')
if (!/^sha256:[0-9a-f]{64}$/.test(lock.source?.package_manifest_sha256 ?? '')) problems.push('package_manifest_sha256 invalid')
if (!/^sha256:[0-9a-f]{64}$/.test(lock.source?.install_tree_sha256 ?? '')) problems.push('install_tree_sha256 invalid')
if (decisions.upstreamTag !== lock.engine.ref) problems.push('decision table targets a different upstream tag')
const entries = Object.entries(decisions.decisions ?? {})
const counts = {}
for (const [name, entry] of entries) {
  counts[entry.decision] = (counts[entry.decision] ?? 0) + 1
  if (!VALID.has(entry.decision)) problems.push(`invalid decision: ${name}`)
  if (typeof entry.reason !== 'string' || !entry.reason.trim()) problems.push(`missing reason: ${name}`)
  if (PRIVACY.test(name) && entry.decision !== 'REJECT') problems.push(`privacy constraint weakened: ${name}`)
  if (TELEMETRY.test(name) && !['REJECT', 'DEFER'].includes(entry.decision)) problems.push(`telemetry not excluded: ${name}`)
}
if (upstream.deltaImport.allowedPackages !== 334) problems.push('allowedPackages baseline changed')
if (upstream.deltaImport.excludedExperimentalPackages !== 59) problems.push('excludedExperimentalPackages baseline changed')
const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean)
const duplicates = []
for (const file of tracked) {
  if (AUTHORITY_SOURCES.has(file) || KNOWN_NON_AUTHORITY.has(file)) continue
  if (!RULE_NAME.test(file) && !/\.(json|md)$/.test(file)) continue
  let text
  try { text = readFileSync(file, 'utf8') } catch { continue }
  if (text.length > 2 * 1024 * 1024) continue
  if (isParallelDecisionSource(file, text)) duplicates.push(file)
}
if (duplicates.length > 0) problems.push(`duplicate cut authority: ${duplicates.join(', ')}`)

const report = {
  schema_version: 1,
  engine: `${lock.engine.ref}@${lock.engine.commit}`,
  decisions: entries.length,
  counts,
  privacy_rejects: entries.filter(([name, entry]) => PRIVACY.test(name) && entry.decision === 'REJECT').length,
  telemetry_excluded: entries.filter(([name, entry]) => TELEMETRY.test(name) && ['REJECT', 'DEFER'].includes(entry.decision)).length,
  allowed_packages: upstream.deltaImport.allowedPackages,
  excluded_experimental_packages: upstream.deltaImport.excludedExperimentalPackages,
  status: problems.length === 0 ? 'PASS' : 'FAIL',
  problems,
}
const serialized = `${JSON.stringify(report, null, 2)}\n`
if (WRITE) {
  writeFileSync('evidence/c4/c4-cut-rules-audit.json', serialized, 'utf8')
  console.log(`c4-cut-rules-audit: ${report.status} (${report.decisions} decisions, ${report.privacy_rejects} privacy rejects)`)
} else {
  console.log(serialized.trim())
}
if (problems.length > 0) process.exit(1)
