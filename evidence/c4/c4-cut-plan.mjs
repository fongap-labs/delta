/**
 * C4 deterministic cut-plan derivation from authoritative rules (read-only).
 *
 * Applies engine/upstream-decisions.json and upstream.lock.json to the locked
 * official @deepseek-ai/dsh dependencies. Does not create a second authority:
 * every keep/exclude decision is derived from the existing reviewed rules.
 * Usage: node evidence/c4/c4-cut-plan.mjs [--write] [--manifest <locked-package-manifest.json>]
 */
import { readRuntimeInputs } from '../../scripts/runtime-inputs.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const WRITE = args.includes('--write')
const manifestIndex = args.indexOf('--manifest')
const manifestPath = manifestIndex >= 0 ? args[manifestIndex + 1] : null
if (manifestIndex >= 0 && (!manifestPath || manifestPath.startsWith('--'))) {
  console.error('--manifest requires a file path')
  process.exit(1)
}

const lock = readRuntimeInputs('engine/lock.json')
const decisions = JSON.parse(readFileSync('engine/upstream-decisions.json', 'utf8')).decisions ?? {}
const VALID = new Set(['KEEP', 'UPDATE', 'RESTORE', 'ADOPT', 'ADAPT', 'REPLACE', 'DEFER', 'REJECT', 'REMOVE'])
const PRIVACY = /liveshare|anonymous-user-id|product-analytics|message-feedback/i
const AUTHORITY = ['engine/lock.json', 'engine/runtime-inputs.json', 'engine/upstream-decisions.json', 'upstream.lock.json']
const problems = []
let status = 'PASS'

// Reuse the single authoritative rule integrity audit instead of duplicating it.
try {
  const result = spawnSync(process.execPath, ['evidence/c4/c4-cut-rules-audit.mjs'], { encoding: 'utf8' })
  if (result.error) throw result.error
  const audit = JSON.parse(result.stdout)
  if (result.status !== 0 || audit.status !== 'PASS') {
    status = 'FAIL'
    if (!audit.problems?.length) problems.push(`rule audit failed: exit=${result.status}`)
    for (const problem of audit.problems ?? []) problems.push(`rule audit: ${problem}`)
  }
} catch (error) {
  status = 'FAIL'
  problems.push(`rule audit unavailable: ${error.message ?? String(error)}`)
}

let published
let inputSource
let manifestDigest = null
if (manifestPath) {
  const rawManifest = readFileSync(manifestPath, 'utf8')
  manifestDigest = `sha256:${createHash('sha256').update(rawManifest).digest('hex')}`
  published = JSON.parse(rawManifest)
  inputSource = `local-manifest:${manifestPath}`
  const expectedManifestDigest = lock.source?.package_manifest_sha256
  if (!/^sha256:[0-9a-f]{64}$/.test(expectedManifestDigest ?? '')) {
    status = 'FAIL'
    problems.push('engine lock package manifest digest is invalid')
  } else if (manifestDigest !== expectedManifestDigest) {
    status = 'FAIL'
    problems.push(`candidate package manifest digest mismatch: expected ${expectedManifestDigest}, got ${manifestDigest}`)
  }
} else {
  try {
    const response = await fetch(`https://registry.npmjs.org/@deepseek-ai/dsh/${lock.engine.version}`)
    if (!response.ok) throw new Error(`npm registry lookup failed: HTTP ${response.status}`)
    published = await response.json()
    inputSource = 'registry.npmjs.org'
  } catch (error) {
    status = status === 'FAIL' ? 'FAIL' : 'BLOCKED'
    problems.push(`official npm manifest unavailable: ${error.message ?? String(error)}; restore registry access or supply --manifest <same-version manifest>`)
  }
}

if (published) {
  if (published.name !== '@deepseek-ai/dsh') {
    status = 'FAIL'
    problems.push(`manifest name mismatch: ${published.name ?? '<missing>'} != @deepseek-ai/dsh`)
  }
  if (published.version !== lock.engine.version) {
    status = 'FAIL'
    problems.push(`manifest version mismatch: ${published.version} != ${lock.engine.version}`)
  }
  const direct = Object.entries(published.dependencies ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const plan = { keep: [], exclude: [], undecided: [] }
  const privacyRejects = []
  let safetyFailure = false

  for (const [name, range] of direct) {
    const decision = decisions[name]?.decision
    if (decision !== undefined && !VALID.has(decision)) {
      status = 'FAIL'
      safetyFailure = true
      problems.push(`invalid decision for ${name}: ${decision}`)
    }
    if (PRIVACY.test(name)) {
      if (decision !== 'REJECT') {
        status = 'FAIL'
        safetyFailure = true
        problems.push(`privacy package not REJECT: ${name}`)
      } else {
        privacyRejects.push(name)
      }
    }
    if (decision === 'REJECT' || decision === 'DEFER' || decision === 'REMOVE') {
      plan.exclude.push({ name, range, decision })
    } else if (VALID.has(decision)) {
      if (PRIVACY.test(name)) {
        status = 'FAIL'
        safetyFailure = true
      }
      plan.keep.push({ name, range, decision })
    } else {
      plan.undecided.push({ name, range, decision: decision ?? null })
    }
  }

  if (plan.undecided.length > 0) {
    if (!safetyFailure && status !== 'FAIL') status = 'REVIEW_REQUIRED'
    problems.push(`${plan.undecided.length} official direct dependency lacks a reviewed decision: ${plan.undecided.map(item => item.name).join(', ')} (authority: ${AUTHORITY.join(', ')})`)
  }

  const report = {
    schema_version: 1,
    source: `@deepseek-ai/dsh@${lock.engine.version}`,
    input_source: inputSource,
    manifest_sha256: manifestDigest,
    authority: AUTHORITY,
    direct_dependencies: direct.length,
    keep: plan.keep.length,
    exclude: plan.exclude.length,
    excluded_names: plan.exclude.map(item => item.name),
    privacy_rejects: privacyRejects,
    undecided: plan.undecided,
    status,
    problems,
  }
  const serialized = `${JSON.stringify(report, null, 2)}\n`
  if (WRITE) writeFileSync('evidence/c4/c4-cut-plan.json', serialized, 'utf8')
  console.log(serialized.trim())
  if (status !== 'PASS') process.exit(1)
} else {
  const report = {
    schema_version: 1,
    source: `@deepseek-ai/dsh@${lock.engine.version}`,
    input_source: inputSource ?? 'unavailable',
    authority: AUTHORITY,
    status,
    problems,
  }
  console.log(JSON.stringify(report, null, 2))
  process.exit(1)
}
