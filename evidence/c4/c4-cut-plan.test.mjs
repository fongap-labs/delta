/**
 * Regression tests for c4-cut-plan.mjs privacy classification and status semantics.
 * Uses synthetic manifests in isolated repositories under .work/.
 * Usage: node evidence/c4/c4-cut-plan.test.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFixtureLock } from './test-lock.mjs'

const root = process.cwd()
const workDir = join(root, '.work')
mkdirSync(workDir, { recursive: true })
const rules = JSON.parse(readFileSync('engine/upstream-decisions.json', 'utf8'))
const version = rules.upstreamTag.replace(/^dsh-v/, '')
const dir = mkdtempSync(join(workDir, 'c4-plan-test-'))

function resetTree() {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const files = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: root, encoding: 'utf8' })
    .trim().split(/\r?\n/)
  for (const file of files) {
    const dest = join(dir, file)
    mkdirSync(join(dest, '..'), { recursive: true })
    cpSync(join(root, file), dest)
  }
  writeFixtureLock(dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
}

function runCase(name, { manifest, manifestVersion = version, mutateDecisions, fixtureVersion, trustedManifest, expect }) {
  resetTree()
  const manifestPath = join(dir, 'manifest.json')
  const candidate = { name: '@deepseek-ai/dsh', version: manifestVersion, dependencies: manifest }
  const rawCandidate = JSON.stringify(candidate)
  const trusted = trustedManifest ?? candidate
  const trustedDigest = `sha256:${createHash('sha256').update(JSON.stringify(trusted)).digest('hex')}`
  writeFileSync(manifestPath, rawCandidate)
  writeFixtureLock(dir, fixtureVersion, trustedDigest)
  if (mutateDecisions) {
    const decisionPath = join(dir, 'engine/upstream-decisions.json')
    const doc = JSON.parse(readFileSync(decisionPath, 'utf8'))
    mutateDecisions(doc.decisions)
    writeFileSync(decisionPath, JSON.stringify(doc, null, 2))
    execFileSync('git', ['add', 'engine/upstream-decisions.json'], { cwd: dir })
  }
  const result = spawnSync('node', ['evidence/c4/c4-cut-plan.mjs', '--manifest', manifestPath], {
    cwd: dir,
    encoding: 'utf8',
  })
  const report = JSON.parse(result.stdout)
  const pass = result.status === expect.exit && report.status === expect.status
    && expect.problems.every(fragment => report.problems.some(p => p.includes(fragment)))
    && expect.absent.every(fragment => !report.problems.some(p => p.includes(fragment)))
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} :: exit=${result.status} status=${report.status} privacy_rejects=${JSON.stringify(report.privacy_rejects)} problems=${report.problems.length}`)
  if (!pass) console.log(`  expected=${JSON.stringify(expect)} actual=${JSON.stringify(report.problems)}`)
  return pass
}

const privacy = '@deepseek-ai/dsh-experimental-liveshare'
const results = []
try {
  results.push(runCase('REJECT privacy package only in exclusion records clears privacy check', {
    manifest: { [privacy]: version, '@deepseek-ai/unreviewed-a': '1.0.0' },
    expect: {
      exit: 1, status: 'REVIEW_REQUIRED',
      problems: ['@deepseek-ai/unreviewed-a'], absent: ['privacy package present in cut plan'],
    },
  }))
  results.push(runCase('required privacy REJECT missing fails closed', {
    manifest: { [privacy]: version },
    mutateDecisions: d => { delete d[privacy] },
    expect: { exit: 1, status: 'FAIL', problems: [`privacy package not REJECT: ${privacy}`], absent: [] },
  }))
  results.push(runCase('privacy package demoted to DEFER fails closed', {
    manifest: { [privacy]: version },
    mutateDecisions: d => { d[privacy].decision = 'DEFER' },
    expect: { exit: 1, status: 'FAIL', problems: [`privacy package not REJECT: ${privacy}`], absent: [] },
  }))
  results.push(runCase('privacy package entering keep set fails closed', {
    manifest: { [privacy]: version },
    mutateDecisions: d => { d[privacy].decision = 'KEEP' },
    expect: { exit: 1, status: 'FAIL', problems: [`privacy package not REJECT: ${privacy}`], absent: [] },
  }))
  results.push(runCase('undecided ordinary dependency reports REVIEW_REQUIRED with package and authority', {
    manifest: { '@deepseek-ai/unreviewed-b': '1.0.0' },
    expect: {
      exit: 1, status: 'REVIEW_REQUIRED',
      problems: ['@deepseek-ai/unreviewed-b', 'engine/upstream-decisions.json'], absent: [],
    },
  }))
  const keepName = Object.keys(rules.decisions).find(name => rules.decisions[name].decision === 'KEEP')
  if (!keepName) throw Error('Missing KEEP fixture')
  results.push(runCase('fully decided dependencies pass', {
    manifest: { [keepName]: version },
    expect: { exit: 0, status: 'PASS', problems: [], absent: [] },
  }))
  results.push(runCase('same-version incomplete offline manifest fails its locked digest', {
    manifest: { [keepName]: version },
    trustedManifest: {
      name: '@deepseek-ai/dsh',
      version,
      dependencies: { [keepName]: version, '@deepseek-ai/dsh-web': version },
    },
    expect: {
      exit: 1, status: 'FAIL', problems: ['candidate package manifest digest mismatch'], absent: [],
    },
  }))
  results.push(runCase('manifest version mismatch fails', {
    manifest: {},
    manifestVersion: '0.0.0-wrong',
    expect: { exit: 1, status: 'FAIL', problems: ['version mismatch'], absent: [] },
  }))
  results.push(runCase('audit rejection preserves the upstream tag diagnostic', {
    manifest: { [keepName]: version },
    fixtureVersion: '0.0.0-mismatch',
    manifestVersion: '0.0.0-mismatch',
    expect: { exit: 1, status: 'FAIL', problems: ['rule audit: decision table targets a different upstream tag'],
      absent: ['rule audit unavailable'] },
  }))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
if (results.some(item => !item)) process.exit(1)
