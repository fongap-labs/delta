/**
 * C4 deterministic cut-plan derivation from authoritative rules (read-only).
 *
 * Applies engine/upstream-decisions.json and upstream.lock.json to the locked
 * official @deepseek-ai/dsh dependencies. Does not create a second authority:
 * every keep/exclude decision is derived from the existing reviewed rules.
 * Usage: node evidence/c4/c4-cut-plan.mjs [--write]
 */
import { readFileSync, writeFileSync } from 'node:fs'

const WRITE = process.argv.includes('--write')
const lock = JSON.parse(readFileSync('engine/lock.json', 'utf8'))
const decisions = JSON.parse(readFileSync('engine/upstream-decisions.json', 'utf8')).decisions
const response = await fetch(`https://registry.npmjs.org/@deepseek-ai/dsh/${lock.engine.version}`)
if (!response.ok) throw new Error(`npm registry lookup failed: HTTP ${response.status}`)
const published = await response.json()
const direct = Object.entries(published.dependencies ?? {}).sort(([a], [b]) => a.localeCompare(b))

const plan = { keep: [], exclude: [], undecided: [] }
const PRIVACY = /liveshare|anonymous-user-id|product-analytics|message-feedback/i
for (const [name, range] of direct) {
  const decision = decisions[name]?.decision
  if (PRIVACY.test(name) && decision !== 'REJECT') throw new Error(`privacy package not REJECT: ${name}`)
  if (decision === 'REJECT' || decision === 'DEFER' || decision === 'REMOVE') plan.exclude.push({ name, range, decision })
  else if (decision === 'KEEP' || decision === 'ADOPT' || decision === 'ADAPT' || decision === 'UPDATE' || decision === 'RESTORE' || decision === 'REPLACE') plan.keep.push({ name, range, decision })
  else plan.undecided.push({ name, range, decision: decision ?? null })
}

const problems = []
if (plan.undecided.length > 0) problems.push(`${plan.undecided.length} official direct dependency lacks a reviewed decision`)
if (plan.exclude.some(item => PRIVACY.test(item.name))) problems.push('privacy package present in cut plan')

const report = {
  schema_version: 1,
  source: `@deepseek-ai/dsh@${lock.engine.version}`,
  authority: ['engine/lock.json', 'engine/upstream-decisions.json', 'upstream.lock.json'],
  direct_dependencies: direct.length,
  keep: plan.keep.length,
  exclude: plan.exclude.length,
  excluded_names: plan.exclude.map(item => item.name),
  undecided: plan.undecided,
  status: problems.length === 0 ? 'PASS' : 'FAIL',
  problems,
}
const serialized = `${JSON.stringify(report, null, 2)}\n`
if (WRITE) writeFileSync('evidence/c4/c4-cut-plan.json', serialized, 'utf8')
console.log(`c4-cut-plan: ${report.status} direct=${report.direct_dependencies} keep=${report.keep} exclude=${report.exclude} undecided=${report.undecided.length}`)
if (problems.length > 0) process.exit(1)
