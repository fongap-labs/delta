/**
 * Positive/negative regression checks for scripts/delta-verify.mjs.
 * Uses isolated temporary Git repositories under .work/ and never modifies the user index.
 * Usage: node scripts/delta-verify.test.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const workDir = join(root, '.work')
mkdirSync(workDir, { recursive: true })
const dir = mkdtempSync(join(workDir, 'delta-verify-test-'))
const manifest = join(dir, 'manifest.json')

import { writeFixtureLock } from '../evidence/c4/test-lock.mjs'

function resetTree() {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const files = ['scripts/runtime-inputs.mjs', 'engine/lock.json', 'engine/upstream-decisions.json', 'upstream.lock.json',
    '.github/release.manifest.json', '.github/execution-manifest.json', '.gitignore']
  for (const file of files) {
    const dest = join(dir, file)
    mkdirSync(join(dest, '..'), { recursive: true })
    cpSync(join(root, file), dest)
  }
  const engine = writeFixtureLock(dir)
  const rawManifest = JSON.stringify({ name: '@deepseek-ai/dsh', version: engine.version,
    dependencies: { '@deepseek-ai/dsh-experimental-liveshare': engine.version } })
  writeFileSync(manifest, rawManifest)
  writeFixtureLock(dir, engine.version, `sha256:${createHash('sha256').update(rawManifest).digest('hex')}`)
  writeFileSync(join(dir, '.node-version'), process.versions.node)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  cpSync(join(root, 'scripts/delta-verify.mjs'), join(dir, 'scripts/delta-verify.mjs'))
  cpSync(join(root, 'evidence/c4/c4-cut-rules-audit.mjs'), join(dir, 'evidence/c4/c4-cut-rules-audit.mjs'))
  cpSync(join(root, 'evidence/c4/c4-cut-plan.mjs'), join(dir, 'evidence/c4/c4-cut-plan.mjs'))
}

function run(label, expected) {
  const result = spawnSync(process.execPath, ['scripts/delta-verify.mjs', '--ci', '--manifest', manifest], {
    cwd: dir,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  })
  const report = JSON.parse(result.stdout)
  const pass = result.status === expected.exit && report.overall_status === expected.overall
    && Object.entries(expected.checks).every(([name, status]) => report.checks[name]?.status === status)
  console.log(`${pass ? 'PASS' : 'FAIL'} ${label} :: exit=${result.status} overall=${report.overall_status} checks=${JSON.stringify(Object.fromEntries(Object.entries(report.checks).map(([k, v]) => [k, v.status])))}`)
  if (!pass) console.log(`  expected=${JSON.stringify(expected)} blocking=${JSON.stringify(report.blocking_reasons)}`)
  return pass
}

const results = []
try {
  resetTree()
  results.push(run('clean baseline never aggregates missing capabilities as PASS', {
    exit: 1, overall: 'BLOCKED',
    checks: { 'node.version': 'PASS', 'engine.lock': 'PASS', 'rules.audit': 'PASS', 'cut.plan': 'PASS', 'forbidden.content': 'PASS', 'central.contract': 'BLOCKED', 'product.tests': 'BLOCKED' },
  }))

  writeFileSync(join(dir, '.node-version'), `${process.versions.node.split('.')[0]}.0.999`)
  results.push(run('CI rejects a different Node version', {
    exit: 1, overall: 'FAIL', checks: { 'node.version': 'FAIL' },
  }))

  resetTree()
  rmSync(join(dir, 'engine/lock.json'))
  results.push(run('missing engine lock fails', {
    exit: 1, overall: 'FAIL', checks: { 'engine.lock': 'FAIL' },
  }))

  resetTree()
  const lockPath = join(dir, 'engine/lock.json')
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  lock.source.tarball_integrity = `sha256:${'e'.repeat(64)}`
  writeFileSync(lockPath, JSON.stringify(lock, null, 2))
  results.push(run('unreviewed archive digest fails', {
    exit: 1, overall: 'FAIL', checks: { 'engine.lock': 'FAIL' },
  }))

  resetTree()
  const installLockPath = join(dir, 'engine/runtime-inputs.json')
  const installLock = JSON.parse(readFileSync(installLockPath, 'utf8'))
  Object.values(installLock)[0].install_tree_sha256 = 'sha256:deadbeef'
  writeFileSync(installLockPath, JSON.stringify(installLock, null, 2))
  results.push(run('invalid install tree digest fails', {
    exit: 1, overall: 'FAIL', checks: { 'engine.lock': 'FAIL' },
  }))

  resetTree()
  const packageLockPath = join(dir, 'engine/runtime-inputs.json')
  const packageLock = JSON.parse(readFileSync(packageLockPath, 'utf8'))
  Object.values(packageLock)[0].package_manifest_sha256 = 'sha256:deadbeef'
  writeFileSync(packageLockPath, JSON.stringify(packageLock, null, 2))
  results.push(run('invalid package manifest digest fails', {
    exit: 1, overall: 'FAIL', checks: { 'engine.lock': 'FAIL' },
  }))

  resetTree()
  const forbidden = join(dir, 'node_modules/forbidden/index.js')
  mkdirSync(join(forbidden, '..'), { recursive: true })
  writeFileSync(forbidden, '// forbidden fixture\n')
  execFileSync('git', ['add', '-f', 'node_modules/forbidden/index.js'], { cwd: dir })
  results.push(run('forbidden content in index fails', {
    exit: 1, overall: 'FAIL', checks: { 'forbidden.content': 'FAIL' },
  }))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
if (results.some(item => !item)) process.exit(1)
