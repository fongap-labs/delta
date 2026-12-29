/**
 * Regression tests for c4-cut-rules-audit.mjs authority classification.
 * Uses isolated temporary Git repositories under .work/ and never touches the user index.
 * Usage: node evidence/c4/c4-cut-rules-audit.test.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFixtureLock } from './test-lock.mjs'

const root = process.cwd()
const workDir = join(root, '.work')
mkdirSync(workDir, { recursive: true })

function makeFixture(name) {
  const dir = mkdtempSync(join(workDir, `c4-audit-${name}-`))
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
  return dir
}

function runAudit(dir) {
  const result = spawnSync('node', ['evidence/c4/c4-cut-rules-audit.mjs'], { cwd: dir, encoding: 'utf8' })
  return { exit: result.status, report: JSON.parse(result.stdout) }
}

const cases = []
const baseline = makeFixture('baseline')
try {
  const { exit, report } = runAudit(baseline)
  cases.push({
    name: 'known audit/report artifacts are not duplicate authorities',
    pass: exit === 0 && report.status === 'PASS' && report.problems.length === 0,
    detail: `exit=${exit} status=${report.status} problems=${JSON.stringify(report.problems)}`,
  })
  writeFixtureLock(baseline, '0.0.0-mismatch')
  const mismatch = runAudit(baseline)
  cases.push({
    name: 'decision tag mismatch blocks the audit',
    pass: mismatch.exit === 1 && mismatch.report.status === 'FAIL' &&
      mismatch.report.problems.includes('decision table targets a different upstream tag'),
    detail: `exit=${mismatch.exit} status=${mismatch.report.status}`,
  })
} finally {
  rmSync(baseline, { recursive: true, force: true })
}

const parallelJson = makeFixture('parallel-json')
try {
  const extra = 'evidence/c4/extra-decisions.json'
  writeFileSync(join(parallelJson, extra), JSON.stringify({
    upstreamTag: 'dsh-v0.3.0-rc.5',
    decisions: { '@deepseek-ai/dsh-experimental-liveshare': { decision: 'REJECT', reason: 'parallel' } },
  }))
  execFileSync('git', ['add', extra], { cwd: parallelJson })
  const { exit, report } = runAudit(parallelJson)
  cases.push({
    name: 'second JSON decision source is blocked',
    pass: exit === 1 && report.status === 'FAIL' && report.problems.some(p => p.includes(extra)),
    detail: `exit=${exit} status=${report.status} problems=${JSON.stringify(report.problems)}`,
  })
} finally {
  rmSync(parallelJson, { recursive: true, force: true })
}

const parallelMd = makeFixture('parallel-md')
try {
  const extra = 'evidence/c4/extra-rules.md'
  writeFileSync(join(parallelMd, extra), [
    '| package | decision |',
    '| --- | --- |',
    '| @deepseek-ai/a | KEEP |',
    '| @deepseek-ai/b | DEFER |',
    '| @deepseek-ai/c | REJECT |',
  ].join('\n'))
  execFileSync('git', ['add', extra], { cwd: parallelMd })
  const { exit, report } = runAudit(parallelMd)
  cases.push({
    name: 'second Markdown decision table is blocked',
    pass: exit === 1 && report.status === 'FAIL' && report.problems.some(p => p.includes(extra)),
    detail: `exit=${exit} status=${report.status} problems=${JSON.stringify(report.problems)}`,
  })
} finally {
  rmSync(parallelMd, { recursive: true, force: true })
}

const weakened = makeFixture('weakened')
try {
  const authority = 'engine/upstream-decisions.json'
  const path = join(weakened, authority)
  const doc = JSON.parse(readFileSync(path, 'utf8'))
  doc.decisions['@deepseek-ai/dsh-experimental-liveshare'].decision = 'DEFER'
  writeFileSync(path, JSON.stringify(doc, null, 2))
  execFileSync('git', ['add', authority], { cwd: weakened })
  const { exit, report } = runAudit(weakened)
  cases.push({
    name: 'weakened privacy decision is still blocked',
    pass: exit === 1 && report.status === 'FAIL' && report.problems.some(p => /privacy constraint weakened/.test(p)),
    detail: `exit=${exit} status=${report.status} problems=${JSON.stringify(report.problems)}`,
  })
} finally {
  rmSync(weakened, { recursive: true, force: true })
}

for (const item of cases) console.log(`${item.pass ? 'PASS' : 'FAIL'} ${item.name} :: ${item.detail}`)
if (cases.some(item => !item.pass)) process.exit(1)
