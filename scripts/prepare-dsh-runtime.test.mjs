import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { hashInstallTree, isEscapingRelativePath } from './dsh-runtime-integrity.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const prepareScript = join(repoRoot, 'scripts', 'prepare-dsh-runtime.mjs')
const workRoot = join(repoRoot, '.work')

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function runPrepare(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: repoRoot, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr }))
  })
}

function createFixture() {
  const root = mkdtempSync(join(workRoot, 'prepare-dsh-runtime-test-'))
  const source = join(root, 'install')
  const targetRoot = join(source, 'node_modules', '@delta', 'target')
  const targetText = "export const value = 'before'\n"
  const patchedText = "export const value = 'after'\n"
  writeJson(join(source, 'package', 'package.json'), { name: '@deepseek-ai/dsh', version: '0.4.0-rc.1' })
  mkdirSync(join(source, 'package', 'lib'), { recursive: true })
  writeFileSync(join(source, 'package', 'lib', 'bin.js'), 'process.exit(0)\n')
  writeJson(join(source, 'package', 'lib', 'assets', 'node_modules', '@deepseek-ai', 'dsh-experimental-nested', 'package.json'), {
    name: '@deepseek-ai/dsh-experimental-nested',
    version: '0.4.0-rc.1',
  })
  writeJson(join(source, 'package', 'node_modules', '@deepseek-ai', 'dsh-experimental-package', 'package.json'), {
    name: '@deepseek-ai/dsh-experimental-package',
    version: '0.4.0-rc.1',
  })
  writeJson(join(targetRoot, 'package.json'), { name: '@delta/target', version: '0.4.0-rc.1' })
  writeFileSync(join(targetRoot, 'index.js'), targetText)
  writeJson(join(targetRoot, 'node_modules', '@deepseek-ai', 'dsh-experimental-fixture', 'package.json'), {
    name: '@deepseek-ai/dsh-experimental-fixture',
    version: '0.4.0-rc.1',
  })

  const patch = {
    patch_id: 'delta-test-patch',
    order: 1,
    target: '@delta/target',
    version: '0.4.0-rc.1',
    reason: 'Regression fixture',
    files: [{
      path: 'index.js',
      baseline_sha256: hash(targetText),
      patched_sha256: hash(patchedText),
      edits: [{ find: 'before', replace: 'after' }],
    }],
  }
  const patchRaw = `${JSON.stringify(patch, null, 2)}\n`
  const patches = join(root, 'patches')
  writeJson(join(patches, 'manifest.json'), {
    schema_version: 1,
    engine: 'dsh-v0.4.0-rc.1',
    version: '0.4.0-rc.1',
    patches: [{
      order: 1,
      patch_id: patch.patch_id,
      file: '01-test-patch.json',
      sha256: hash(patchRaw),
      target: patch.target,
      target_version: patch.version,
    }],
  })
  writeFileSync(join(patches, '01-test-patch.json'), patchRaw)

  const decisions = join(root, 'decisions.json')
  writeJson(decisions, {
    decisions: {
      '@delta/target': { decision: 'KEEP', reason: 'Fixture package' },
      '@deepseek-ai/dsh-experimental-fixture': { decision: 'REJECT', reason: 'Fixture exclusion' },
      '@deepseek-ai/dsh-experimental-package': { decision: 'REJECT', reason: 'Fixture package-level exclusion' },
      '@deepseek-ai/dsh-experimental-nested': { decision: 'REJECT', reason: 'Fixture deep package-level exclusion' },
    },
  })
  const lock = join(root, 'lock.json')
  writeJson(lock, {
    schema_version: 1,
    engine: {
      ref: 'dsh-v0.4.0-rc.1',
      version: '0.4.0-rc.1',
      commit: 'a'.repeat(40),
    },
    source: {
      tarball_integrity: `sha256:${'b'.repeat(64)}`,
    },
  })
  writeJson(join(root, 'runtime-inputs.json'), {
    [`sha256:${'b'.repeat(64)}`]: {
      package_manifest_sha256: `sha256:${hash(readFileSync(join(source, 'package', 'package.json')))}`,
      install_tree_sha256: `sha256:${hashInstallTree(source).sha256}`,
    },
  })
  return { root, source, targetRoot, lock, decisions, patches }
}

test('strict runtime verifies install bytes and overlays only patched files after recursive exclusions', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  const output = join(fixture.root, 'strict-runtime')
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  const args = [
    prepareScript,
    '--output', output,
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ]
  const prepared = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.equal(prepared.status, 0, `${prepared.stderr}\n${prepared.stdout}`)
  const patchedTarget = join(output, 'node_modules', '@delta', 'target')
  assert.equal(readFileSync(join(patchedTarget, 'index.js'), 'utf8'), "export const value = 'after'\n")
  assert.equal(existsSync(join(patchedTarget, 'node_modules', '@deepseek-ai', 'dsh-experimental-fixture')), false)
  assert.equal(existsSync(join(output, 'package', 'node_modules', '@deepseek-ai', 'dsh-experimental-package')), false)
  assert.equal(
    existsSync(join(output, 'package', 'lib', 'assets', 'node_modules', '@deepseek-ai', 'dsh-experimental-nested')),
    false,
  )
  const runtime = JSON.parse(readFileSync(join(output, 'runtime.json'), 'utf8'))
  assert.equal(runtime.source_install_tree_sha256, Object.values(JSON.parse(readFileSync(join(fixture.root, 'runtime-inputs.json'), 'utf8')))[0].install_tree_sha256)

  writeFileSync(join(fixture.source, 'package', 'lib', 'bin.js'), 'process.exit(1)\n')
  const tamperedOutput = join(fixture.root, 'tampered-runtime')
  const rejected = spawnSync(process.execPath, [
    ...args.slice(0, 2),
    tamperedOutput,
    ...args.slice(2),
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /Install root digest mismatch/)
})

test('patch application rejects Windows-style traversal paths', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  const output = join(fixture.root, 'unsafe-runtime')
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  const patchPath = join(fixture.patches, '01-test-patch.json')
  const patch = JSON.parse(readFileSync(patchPath, 'utf8'))
  patch.files[0].path = '..\\outside'
  const patchRaw = `${JSON.stringify(patch, null, 2)}\n`
  writeFileSync(patchPath, patchRaw)
  writeJson(join(fixture.patches, 'manifest.json'), {
    schema_version: 1,
    engine: 'dsh-v0.4.0-rc.1',
    version: '0.4.0-rc.1',
    patches: [{
      order: 1,
      patch_id: patch.patch_id,
      file: '01-test-patch.json',
      sha256: hash(patchRaw),
      target: patch.target,
      target_version: patch.version,
    }],
  })

  const rejected = spawnSync(process.execPath, [
    prepareScript,
    '--output', output,
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /Unsafe patch path/)
})

test('runtime output nested in the verified source tree is rejected before copying', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  const output = join(fixture.source, 'package', 'generated-runtime')
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  const rejected = spawnSync(process.execPath, [
    prepareScript,
    '--output', output,
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /Output must be outside the verified install root/)
  assert.equal(existsSync(output), false)
})

test('runtime preparation never removes or overwrites a pre-existing output directory', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  const output = join(fixture.root, 'existing-runtime')
  const sentinel = join(output, 'keep.txt')
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  mkdirSync(output)
  writeFileSync(sentinel, 'keep')
  const rejected = spawnSync(process.execPath, [
    prepareScript,
    '--output', output,
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /Output already exists/)
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep')
})

test('concurrent runtime preparation cannot replace the winning output', async t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  const output = join(fixture.root, 'concurrent-runtime')
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  const args = [
    prepareScript,
    '--output', output,
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ]
  const results = await Promise.all([runPrepare(args), runPrepare(args)])
  assert.equal(results.filter(result => result.status === 0).length, 1, JSON.stringify(results))
  assert.equal(results.filter(result => result.status !== 0).length, 1)
  assert.equal(existsSync(join(output, 'runtime.json')), true)
  assert.equal(JSON.parse(readFileSync(join(output, 'runtime.json'), 'utf8')).engine, 'dsh-v0.4.0-rc.1')
})

test('runtime output redirected into the verified source tree is rejected before copying', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  const alias = join(fixture.root, 'source-alias')
  const output = join(alias, 'package', 'generated-runtime')
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  symlinkSync(fixture.source, alias, 'junction')
  const rejected = spawnSync(process.execPath, [
    prepareScript,
    '--output', output,
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /Output must be outside the verified install root/)
  assert.equal(existsSync(join(fixture.source, 'package', 'generated-runtime')), false)
})

test('runtime preparation rejects an output on an unavailable Windows volume', t => {
  if (process.platform !== "win32") return t.skip("Windows drive letters require Windows")
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  const drive = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find(letter => !existsSync(`${letter}:\\`))
  if (!drive) return t.skip('No unavailable drive letter is available for this test')
  const output = `${drive}:\\delta-runtime-test-${process.pid}`
  const rejected = spawnSync(process.execPath, [
    prepareScript,
    '--output', output,
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 5000 })
  assert.notEqual(rejected.error?.code, 'ETIMEDOUT', 'path validation must terminate')
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /Cannot resolve physical path ancestor/)
})

test('install tree symlink boundary recognizes POSIX and Windows parent traversal', () => {
  assert.equal(isEscapingRelativePath('../outside'), true)
  assert.equal(isEscapingRelativePath('..\\outside'), true)
  assert.equal(isEscapingRelativePath('inside/file'), false)
})

test('same-version DSH package manifest with changed bytes fails its lock digest', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  const packageJson = join(fixture.source, 'package', 'package.json')
  const manifest = JSON.parse(readFileSync(packageJson, 'utf8'))
  manifest.description = 'Modified same-version fixture'
  writeJson(packageJson, manifest)
  const rejected = spawnSync(process.execPath, [
    prepareScript,
    '--output', join(fixture.root, 'manifest-tampered-runtime'),
    '--source', fixture.source,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /package manifest digest mismatch/)
})

test('explicit tarball digest is verified before reusing a valid install cache', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  const cacheDir = join(fixture.root, 'cache')
  const cachedInstall = join(cacheDir, 'install-0.4.0-rc.1')
  const badTarball = join(fixture.root, 'wrong-dsh.tgz')
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  cpSync(fixture.source, cachedInstall, { recursive: true })
  writeFileSync(badTarball, 'not-the-locked-tarball')

  const rejected = spawnSync(process.execPath, [
    prepareScript,
    '--output', join(fixture.root, 'cached-runtime'),
    '--cache-dir', cacheDir,
    '--tarball', badTarball,
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
    '--patches', fixture.patches,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stderr}\n${rejected.stdout}`, /Official tarball digest mismatch/)
})

test('runtime preparation never fetches a DSH tarball implicitly', t => {
  mkdirSync(workRoot, { recursive: true })
  const fixture = createFixture()
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [
    prepareScript,
    '--output', join(fixture.root, 'network-free-runtime'),
    '--cache-dir', join(fixture.root, 'empty-cache'),
    '--lock', fixture.lock,
    '--decisions', fixture.decisions,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.notEqual(result.status, 0)
  assert.match(`${result.stderr}\n${result.stdout}`, /No verified DSH tarball is available/)
})
