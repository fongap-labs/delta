/**
 * Upstream capability decision audit (G72-A02).
 *
 * Every package in the reviewed upstream surface baseline must carry exactly
 * one decision from the governed vocabulary, and packages that violate the
 * privacy/autonomy hard constraints (experimental scope, telemetry, analytics,
 * remote configuration, session-log export, feedback reporting) must be
 * REJECT. The script fails on any missing, extra, or unsafe decision so the
 * table cannot silently drift.
 */
import { readFileSync } from 'node:fs'

const DECISIONS = new Set(['KEEP', 'UPDATE', 'RESTORE', 'ADOPT', 'ADAPT', 'REPLACE', 'DEFER', 'REJECT', 'REMOVE'])
const PRIVACY_HARD = /experimental-|anonymous-user-id|product-analytics|dsh-otel|session-log-deepseek|remote-config|message-feedback|command-feedback|desktop-publisher/
const surface = JSON.parse(readFileSync(new URL('./upstream-surface.json', import.meta.url), 'utf8'))
const report = JSON.parse(readFileSync(new URL('./upstream-decisions.json', import.meta.url), 'utf8'))

const problems = []
if (report.upstreamTag !== surface.tag) problems.push(`decision table targets ${String(report.upstreamTag)}, surface baseline is ${surface.tag}`)
const expected = new Set([...surface.upstreamOnly, ...surface.localOnly])
const decisions = report.decisions ?? {}
for (const name of expected) {
  const entry = decisions[name]
  if (entry === undefined) { problems.push(`missing decision: ${name}`); continue }
  if (!DECISIONS.has(entry.decision)) problems.push(`invalid decision for ${name}: ${String(entry.decision)}`)
  if (typeof entry.reason !== 'string' || entry.reason.trim().length === 0) problems.push(`missing reason: ${name}`)
  if (PRIVACY_HARD.test(name) && entry.decision !== 'REJECT') {
    problems.push(`privacy/autonomy constraint violated: ${name} must be REJECT, found ${entry.decision}`)
  }
}
for (const name of Object.keys(decisions)) {
  if (!expected.has(name)) problems.push(`decision for a package outside the baseline: ${name}`)
}
const counts = {}
for (const entry of Object.values(decisions)) counts[entry.decision] = (counts[entry.decision] ?? 0) + 1
if (problems.length > 0) {
  console.error('upstream-decisions: failed:')
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`upstream-decisions: ${Object.keys(decisions).length} packages decided against ${surface.tag} (${JSON.stringify(counts)}), privacy constraints hold`)
