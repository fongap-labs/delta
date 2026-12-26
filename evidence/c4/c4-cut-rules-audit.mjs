/**
 * C4 authoritative cut-rule integrity audit (read-only).
 *
 * Verifies that the inherited rules form a complete, non-duplicated,
 * single-source cut contract with no weakened privacy exclusions.
 * Usage: node evidence/c4/c4-cut-rules-audit.mjs [--write]
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const WRITE = process.argv.includes('--write')
const lock = JSON.parse(readFileSync('engine/lock.json', 'utf8'))
const upstream = JSON.parse(readFileSync('upstream.lock.json', 'utf8'))
const decisions = JSON.parse(readFileSync('engine/upstream-decisions.json', 'utf8'))
const VALID = new Set(['KEEP', 'UPDATE', 'RESTORE', 'ADOPT', 'ADAPT', 'REPLACE', 'DEFER', 'REJECT', 'REMOVE'])
const PRIVACY = /liveshare|anonymous-user-id|product-analytics|message-feedback/i
const TELEMETRY = /telemetry/i

const problems = []
if (lock.engine.ref !== `dsh-v${lock.engine.version}`) problems.push('engine ref/version mismatch')
if (!/^[0-9a-f]{40}$/.test(lock.engine.commit)) problems.push('engine commit is not a full SHA')
if (!/^sha256:[0-9a-f]{64}$/.test(lock.source?.tarball_integrity ?? '')) problems.push('tarball_integrity invalid')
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
const duplicates = tracked.filter(path => /decisions|exclusions|cut-rules/i.test(path)
  && path !== 'engine/upstream-decisions.json' && path !== 'docs/delta/DELTA_EXPERIMENTAL_EXCLUSIONS.md')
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
