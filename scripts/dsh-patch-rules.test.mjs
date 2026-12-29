import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { evaluatePatchRule, hash, patchRule } from './dsh-patch-rules.mjs'

const repo = fileURLToPath(new URL('../', import.meta.url))
const from = JSON.parse(readFileSync(join(repo, 'engine/lock.json')))
const version = '9.4.0'
const upstream = from.engine.repository
const baseline = join(repo, 'engine/dsh-patches', from.engine.version)
const manifest = JSON.parse(readFileSync(join(baseline, 'manifest.json')))
const patchFiles = manifest.patches.map(entry => ({ entry, bytes: readFileSync(join(baseline, entry.file)) }))
  .filter(({ bytes }) => JSON.parse(bytes).rule_id)

function fixture(t) {
  mkdirSync(join(repo, '.work'), { recursive: true })
  const root = mkdtempSync(join(repo, '.work/patch-rule-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'node_modules')
  const prior = join(root, 'prior')
  mkdirSync(prior)
  const patches = patchFiles.map(({ entry, bytes }) => {
    writeFileSync(join(prior, entry.file), bytes)
    const patch = JSON.parse(bytes)
    const rule = patchRule(patch)
    const target = join(source, rule.target)
    mkdirSync(target, { recursive: true })
    const packageIdentity = {
      name: rule.target, version, main: 'lib/index.js',
      exports: { '.': { default: './lib/index.js' } },
      ...(rule.rule_id === 'base-privacy-dependencies' ? { dsh: { bundle: { patch: './cordis.patch.yml' } } } : {}),
    }
    writeFileSync(join(target, 'package.json'), JSON.stringify(packageIdentity))
    for (const file of rule.files) {
      const at = join(target, file.path)
      mkdirSync(dirname(at), { recursive: true })
      if (file.path === 'package.json') {
        if (rule.rule_id === 'base-privacy-dependencies') {
          writeFileSync(at, JSON.stringify({
            ...packageIdentity,
            dependencies: { ...Object.fromEntries(rule.absent_after.map(dep => [dep, version])), keep: version },
          }, null, 2))
        } else {
          const keep = { next: version }
          const identifier = { [rule.absent_after[0]]: version }
          writeFileSync(at, JSON.stringify({
            ...packageIdentity,
            peerDependencies: { '@deepseek-ai/cordis': '~4.3.0', ...identifier, ...keep },
            devDependencies: { '@deepseek-ai/dsh-agent': version, ...identifier, ...keep },
          }, null, 2))
        }
      } else {
        const required = (file.required ?? []).filter(anchor => !file.edits.some(edit => edit.find.includes(anchor)))
        writeFileSync(at, [ ...required, ...file.edits.map(edit => edit.find) ].join('\n'))
      }
    }
    return patch
  })
  writeFileSync(join(prior, 'manifest.json'), JSON.stringify({ ...manifest, patches: patchFiles.map(({ entry }) => entry) }))
  const lock = join(root, 'lock.json')
  const production = join(root, 'live-lock.json')
  writeFileSync(production, JSON.stringify(from))
  writeFileSync(lock, JSON.stringify({ ...from, engine: { repository: upstream, ref: `dsh-v${version}`, version } }))
  const output = join(root, 'candidate-patches')
  return { root, source, patches, prior, output, lock, production }
}

function run(script, args) {
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args], { cwd: repo, encoding: 'utf8' })
}

function evaluate(f, index = 2, options = {}) {
  return evaluatePatchRule(f.patches[index], f.source, version, { verifyDigests: false, ...options })
}

test('reuses published rule identities across versions and generates reproducible pinned candidates', t => {
  const f = fixture(t)
  const args = ['--source', f.source, '--lock', f.lock, '--from-dir', f.prior, '--out-dir', f.output, '--write']
  const candidate = run('check-dsh-patch-upgrade.mjs', args)
  assert.equal(candidate.status, 0, candidate.stdout || candidate.stderr)
  const report = JSON.parse(candidate.stdout)
  assert.deepEqual(report.rules.map(rule => rule.status), ['APPLIED', 'APPLIED', 'APPLIED'])
  const applied = run('apply-dsh-patches.mjs', [
    '--source', f.source, '--output', join(f.root, 'applied'), '--lock', f.lock, '--patches', f.output,
  ])
  assert.equal(applied.status, 0, applied.stdout || applied.stderr)
  assert.deepEqual(JSON.parse(applied.stdout).rules, report.rules)
  const second = run('check-dsh-patch-upgrade.mjs', [...args.slice(0, -3), '--out-dir', join(f.root, 'repeat'), '--write'])
  assert.equal(second.status, 0, second.stdout || second.stderr)
  for (const name of ['manifest.json', ...patchFiles.map(({ entry }) => entry.file)]) {
    assert.deepEqual(readFileSync(join(f.output, name)), readFileSync(join(f.root, 'repeat', name)))
  }

  const changed = join(f.source, f.patches[1].target, 'src/adapter.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8') + '\n// Unreviewed input change\n')
  const rejectedOutput = join(f.root, 'rejected')
  const rejected = run('apply-dsh-patches.mjs', [
    '--source', f.source, '--output', rejectedOutput, '--lock', f.lock, '--patches', f.output,
  ])
  assert.equal(rejected.status, 1, rejected.stderr)
  const rejectedReport = JSON.parse(rejected.stdout)
  assert.equal(rejectedReport.status, 'FAILED')
  assert.match(rejectedReport.rules[1].error, /Baseline digest mismatch/)
  assert.deepEqual(rejectedReport.patches, [])
  assert(!existsSync(rejectedOutput))
})

test('repeated execution proves idempotence and accepts upstream policy with exact positive evidence', t => {
  const f = fixture(t)
  for (const [index, patch] of f.patches.entries()) {
    const first = evaluate(f, index)
    assert.equal(first.report.status, 'APPLIED', first.report.error)
    for (const file of first.files) writeFileSync(join(f.source, patch.target, file.file), file.bytes)
    const second = evaluate(f, index)
    assert.equal(second.report.status, 'ALREADY_SATISFIED', second.report.error)
    assert.deepEqual(second.files.map(file => file.bytes), first.files.map(file => file.bytes))
    assert(second.files.every(file => file.before === file.after))
  }
  assert.equal(evaluate(f, 2, { scope: 'upstream-source-audit' }).report.status, 'NOT_APPLICABLE')
})

test('rejects an unexpected layout, missing files, missing anchors and duplicate anchors', t => {
  const f = fixture(t)
  const target = join(f.source, f.patches[2].target)
  const source = join(target, 'src/index.ts')
  const bundle = join(target, 'lib/index.js')
  const original = readFileSync(source, 'utf8')
  const bundleBytes = readFileSync(bundle)
  rmSync(bundle)
  assert.match(evaluate(f).report.error, /file is missing/)
  writeFileSync(bundle, bundleBytes)
  writeFileSync(source, original.replace("defaultModel: 'auxiliary'", "defaultModel: 'changed'"))
  assert.match(evaluate(f).report.error, /anchor counts \[0\]/)
  writeFileSync(source, original.replace("id: 'session-title'", "id: 'unknown'"))
  assert.match(evaluate(f).report.error, /structural anchor/)
  writeFileSync(source, original + '\n' + patchRule(f.patches[2]).files[0].edits[0].find)
  assert.match(evaluate(f).report.error, /expected one structural anchor/)
  writeFileSync(source, original)
  const adapter = join(f.source, f.patches[1].target, 'src/adapter.ts')
  const header = patchRule(f.patches[1]).files.find(file => file.path === 'src/adapter.ts').edits[0].find
  writeFileSync(adapter, readFileSync(adapter, 'utf8') + header)
  assert.match(evaluate(f, 1).report.error, /anchor counts \[2\]/)
  const pkg = join(target, 'package.json')
  writeFileSync(pkg, readFileSync(pkg, 'utf8').replace('lib/index.js', 'dist/index.js'))
  assert.match(evaluate(f).report.error, /layout mismatch/)
})

test('partial candidate failure leaves the reviewed pin and prior manifest intact', t => {
  const f = fixture(t)
  const before = hash(readFileSync(f.production))
  const prior = hash(readFileSync(join(f.prior, 'manifest.json')))
  const candidate = hash(readFileSync(f.lock))
  const target = join(f.source, f.patches[1].target, 'lib/index.js')
  writeFileSync(target, readFileSync(target, 'utf8').replace('resolveUserId()', 'changedIdentity()'))
  const result = run('check-dsh-patch-upgrade.mjs', [
    '--source', f.source, '--lock', f.lock, '--from-dir', f.prior, '--out-dir', f.output, '--write',
  ])
  assert.equal(result.status, 1, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.status, 'REBASE_REQUIRED')
  assert.deepEqual(report.rules.map(rule => rule.status), ['APPLIED', 'FAILED', 'APPLIED'])
  assert.equal(report.written, null)
  assert(!existsSync(f.output))
  assert.equal(hash(readFileSync(f.production)), before)
  assert.equal(hash(readFileSync(f.lock)), candidate)
  assert.equal(hash(readFileSync(join(f.prior, 'manifest.json'))), prior)

  const manifestPath = join(f.prior, 'manifest.json')
  const incomplete = JSON.parse(readFileSync(manifestPath))
  incomplete.patches = incomplete.patches.filter(entry => entry.order !== 2)
  writeFileSync(manifestPath, JSON.stringify(incomplete))
  const missing = run('check-dsh-patch-upgrade.mjs', [
    '--source', f.source, '--lock', f.lock, '--from-dir', f.prior, '--out-dir', f.output, '--write',
  ])
  assert.equal(missing.status, 1, missing.stderr)
  assert.match(JSON.parse(missing.stdout).manual.join(' '), /Missing required DSH patch rules: deepseek-anonymous-identity/)
  assert(!existsSync(f.output))
  assert.equal(hash(readFileSync(f.production)), before)
})
