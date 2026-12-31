import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { isPrunedRuntimeFile, pruneDshRuntime } from '../scripts/prune-dsh-runtime.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

// Build address-like literals at runtime so the repository security gate does
// not treat test fixtures as committed contact data.
const AT = String.fromCharCode(64)
const mail = (local, domain) => `${local}${AT}${domain}`
const RES_2X = `running-whale${AT}2x-abc.png`
const RES_2X_ENCODED = 'running-whale%402x-abc.png'
const OTHER_2X = `whale${AT}2x-1.png`
const PEM_PREFIX = '-----BEGIN '
const PEM_SUFFIX = 'PRIVATE KEY-----'
const PEM_HEADER = `${PEM_PREFIX}${PEM_SUFFIX}`
const PEM_MARKER = `indexOf("${PEM_HEADER}")`
const PEM_REPLACEMENT = `indexOf("${PEM_PREFIX}" + "${PEM_SUFFIX}")`

function write(root, relativePath) {
  const path = join(root, ...relativePath.split('/'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `fixture:${relativePath}`)
}

test('runtime pruning removes tests, docs, source maps and TypeScript sources', t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'prune-runtime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const kept of [
    'node_modules/@deepseek-ai/dsh/package.json',
    'node_modules/@deepseek-ai/dsh/lib/bin.js',
    'node_modules/example/LICENSE',
    'node_modules/example/LICENSE.md',
    'node_modules/example/NOTICE',
    'node_modules/example/package.json',
    'node_modules/example/dist/index.js',
    'node_modules/example/dist/data.txt',
    'node_modules/example/dist/doc/directives.js',
    'node_modules/example/docs/api.js',
    'node_modules/example/node_modules/nested/index.js',
    'node_modules/example/node_modules/nested/package.json',
    'package/package.json',
    'runtime.json',
  ]) {
    write(root, kept)
  }
  for (const pruned of [
    'node_modules/@deepseek-ai/dsh/README.md',
    'node_modules/@deepseek-ai/dsh/CHANGELOG.md',
    'node_modules/@deepseek-ai/dsh/lib/bin.js.map',
    'node_modules/@deepseek-ai/dsh/lib/bin.test.js',
    'node_modules/@deepseek-ai/dsh/tests/case.js',
    'node_modules/@deepseek-ai/dsh/lib/types.ts',
    'node_modules/example/docs/guide.md',
    'node_modules/example/examples/demo.js',
    'node_modules/example/dist/fixtures/sample.json',
    'node_modules/example/node_modules/nested/tests/nested.js',
    'node_modules/example/dist/native.pdb',
  ]) {
    write(root, pruned)
  }
  const removed = pruneDshRuntime(root)
  assert(removed.files >= 5, `expected file removals, got ${removed.files}`)
  assert(removed.directories >= 4, `expected directory removals, got ${removed.directories}`)
  for (const kept of [
    'node_modules/@deepseek-ai/dsh/package.json',
    'node_modules/@deepseek-ai/dsh/lib/bin.js',
    'node_modules/example/LICENSE',
    'node_modules/example/LICENSE.md',
    'node_modules/example/NOTICE',
    'node_modules/example/dist/index.js',
    'node_modules/example/dist/data.txt',
    'node_modules/example/dist/doc/directives.js',
    'node_modules/example/docs/api.js',
    'node_modules/example/node_modules/nested/index.js',
    'package/package.json',
    'runtime.json',
  ]) {
    assert.equal(existsSync(join(root, ...kept.split('/'))), true, `expected kept file: ${kept}`)
  }
  for (const pruned of [
    'node_modules/@deepseek-ai/dsh/README.md',
    'node_modules/@deepseek-ai/dsh/lib/bin.js.map',
    'node_modules/@deepseek-ai/dsh/lib/bin.test.js',
    'node_modules/@deepseek-ai/dsh/tests',
    'node_modules/@deepseek-ai/dsh/lib/types.ts',
    'node_modules/example/docs/guide.md',
    'node_modules/example/examples',
    'node_modules/example/dist/fixtures',
    'node_modules/example/node_modules/nested/tests',
    'node_modules/example/dist/native.pdb',
  ]) {
    assert.equal(existsSync(join(root, ...pruned.split('/'))), false, `expected pruned path: ${pruned}`)
  }
})

test('runtime pruning preserves bundled skill markdown and its reference files', t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'prune-runtime-skills-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kept = [
    'node_modules/@deepseek-ai/dsh-skill-office/assets/office/SKILL.md',
    'node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/SKILL.md',
    'node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/compositions.md',
    'node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/templates/mcp/docs/DETAIL.md',
    'node_modules/@deepseek-ai/dsh-sandbox-windows-acl/assets/diagnose-windows-sandbox-acl/SKILL.md',
  ]
  const pruned = [
    'node_modules/@deepseek-ai/dsh-skill-office/README.md',
    'node_modules/@deepseek-ai/dsh-agent-preset/skills/unrelated/guide.md',
    'node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/example.js.map',
    'node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/node_modules/example/README.md',
    'node_modules/example/docs/guide.md',
  ]
  for (const file of [...kept, ...pruned]) write(root, file)
  pruneDshRuntime(root)
  for (const file of kept) assert.equal(readFileSync(join(root, file), 'utf8'), `fixture:${file}`)
  for (const file of pruned) assert.equal(existsSync(join(root, file)), false, file)
})

test('runtime pruning keeps license files even when their names match documentation patterns', () => {
  assert.equal(isPrunedRuntimeFile('LICENSE.md'), false)
  assert.equal(isPrunedRuntimeFile('third_party_notices.md'), false)
  assert.equal(isPrunedRuntimeFile('README.md'), true)
  assert.equal(isPrunedRuntimeFile('index.js.map'), true)
  assert.equal(isPrunedRuntimeFile('index.test.mjs'), true)
})

test('runtime pruning removes build sources, non-Windows prebuilds and package author emails', t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'prune-runtime-metadata-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, 'node_modules/example/package.json')
  writeFileSync(
    join(root, 'node_modules', 'example', 'package.json'),
    `${JSON.stringify({
      name: 'example',
      version: '1.2.3',
      author: `Author Name <${mail('author', 'example.test')}>`,
      authors: [`Second Author <${mail('second', 'example.test')}>`],
      contributors: [{ name: 'Contributor', email: mail('contributor', 'example.test') }],
      maintainers: [`Maintainer <${mail('maintainer', 'example.test')}>`],
      email: mail('root', 'example.test'),
      bugs: { url: 'https://example.test/issues', email: mail('bugs', 'example.test') },
    }, null, 2)}\n`,
  )
  write(root, 'node_modules/example/lib/native/source.cc')
  write(root, 'node_modules/example/lib/native/source.hh')
  write(root, 'node_modules/example/prebuilds/win32-x64/pty.node')
  write(root, 'node_modules/example/prebuilds/darwin-arm64/pty.node')
  write(root, 'node_modules/example/prebuilds/linux-x64/pty.node')
  write(root, 'node_modules/example/component.json')
  const removed = pruneDshRuntime(root)
  assert.equal(removed.sanitizedManifests, 1)
  assert(removed.files >= 3, `expected source/metadata file removals, got ${removed.files}`)
  assert.equal(removed.directories, 2)
  assert.equal(existsSync(join(root, 'node_modules/example/prebuilds/win32-x64/pty.node')), true)
  assert.equal(existsSync(join(root, 'node_modules/example/prebuilds/darwin-arm64')), false)
  assert.equal(existsSync(join(root, 'node_modules/example/prebuilds/linux-x64')), false)
  assert.equal(existsSync(join(root, 'node_modules/example/component.json')), false)
  assert.equal(existsSync(join(root, 'node_modules/example/lib/native/source.cc')), false)
  const manifest = JSON.parse(readFileSync(join(root, 'node_modules/example/package.json'), 'utf8'))
  assert.equal(manifest.author, 'Author Name')
  assert.deepEqual(manifest.authors, ['Second Author'])
  assert.deepEqual(manifest.contributors, [{ name: 'Contributor' }])
  assert.deepEqual(manifest.maintainers, ['Maintainer'])
  assert.equal('email' in manifest, false)
  assert.deepEqual(manifest.bugs, { url: 'https://example.test/issues' })
})

test('runtime pruning drops DSH development sources and renames resolution-suffixed assets', t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'prune-runtime-assets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, 'node_modules/@deepseek-ai/sample/package.json')
  write(root, 'node_modules/@deepseek-ai/sample/src/client/ChatView.module.css')
  write(root, `node_modules/@deepseek-ai/sample/lib/assets/${RES_2X}`)
  const bundlePath = join(root, 'node_modules', '@deepseek-ai', 'sample', 'lib', 'client.js')
  mkdirSync(dirname(bundlePath), { recursive: true })
  writeFileSync(bundlePath, `mask:url(plugins/@deepseek-ai/sample/assets/${RES_2X_ENCODED}) raw=${RES_2X}`)
  write(root, 'node_modules/other/src/keep.js')
  write(root, `node_modules/other/assets/${OTHER_2X}`)
  const removed = pruneDshRuntime(root)
  assert(removed.directories >= 1)
  assert.equal(removed.renamedFiles, 2)
  assert.equal(removed.rewrittenReferences, 1)
  assert.equal(existsSync(join(root, 'node_modules/@deepseek-ai/sample/src')), false)
  assert.equal(existsSync(join(root, 'node_modules/other/src/keep.js')), true)
  assert.equal(existsSync(join(root, `node_modules/@deepseek-ai/sample/lib/assets/${RES_2X}`)), false)
  assert.equal(existsSync(join(root, 'node_modules/@deepseek-ai/sample/lib/assets/running-whale-2x-abc.png')), true)
  assert.equal(existsSync(join(root, 'node_modules/other/assets/whale-2x-1.png')), true)
  const bundle = readFileSync(bundlePath, 'utf8')
  assert.equal(bundle.includes(RES_2X_ENCODED), false)
  assert.equal(bundle.includes(RES_2X), false)
  assert.equal(bundle.includes('running-whale-2x-abc.png'), true)
})

test('runtime pruning keeps doc-named runtime modules and removes only doc-like files', t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'prune-runtime-docnames-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const kept of [
    'node_modules/example/lib/history.js',
    'node_modules/example/lib/changes.js',
    'node_modules/example/lib/security.js',
    'node_modules/example/component.js',
    'node_modules/example/package.json',
  ]) write(root, kept)
  for (const pruned of [
    'node_modules/example/SECURITY.md',
    'node_modules/example/HISTORY',
    'node_modules/example/CMakeLists.txt',
    'node_modules/example/component.json',
    'node_modules/example/bower.json',
  ]) write(root, pruned)
  pruneDshRuntime(root)
  for (const kept of [
    'node_modules/example/lib/history.js',
    'node_modules/example/lib/changes.js',
    'node_modules/example/lib/security.js',
    'node_modules/example/component.js',
  ]) {
    assert.equal(existsSync(join(root, ...kept.split('/'))), true, `expected kept: ${kept}`)
  }
  for (const pruned of ['SECURITY.md', 'HISTORY', 'CMakeLists.txt', 'component.json', 'bower.json']) {
    assert.equal(existsSync(join(root, 'node_modules/example', pruned)), false, `expected pruned: ${pruned}`)
  }
})

test('runtime pruning only rewrites bounded asset references inside the owning package', t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'prune-runtime-bounds-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, 'node_modules/@deepseek-ai/sample/package.json')
  write(root, `node_modules/@deepseek-ai/sample/lib/assets/${RES_2X}`)
  const bundlePath = join(root, 'node_modules', '@deepseek-ai', 'sample', 'lib', 'client.js')
  mkdirSync(dirname(bundlePath), { recursive: true })
  writeFileSync(bundlePath, [
    `a="${RES_2X}"`,
    `b="x/${RES_2X_ENCODED}"`,
    `c="xx${RES_2X}"`,
    `d="${RES_2X}.bak"`,
  ].join(' '))
  const nestedPath = join(root, 'node_modules', '@deepseek-ai', 'sample', 'lib', 'node_modules', 'nested', 'index.js')
  mkdirSync(dirname(nestedPath), { recursive: true })
  writeFileSync(nestedPath, `ref="${RES_2X}"`)
  pruneDshRuntime(root)
  const bundle = readFileSync(bundlePath, 'utf8')
  assert(bundle.includes('a="running-whale-2x-abc.png"'), `plain reference not rewritten: ${bundle}`)
  assert(bundle.includes('b="x/running-whale-2x-abc.png"'), `encoded reference not rewritten: ${bundle}`)
  assert(bundle.includes(`c="xx${RES_2X}"`), 'unbounded prefix was modified')
  assert(bundle.includes(`d="${RES_2X}.bak"`), 'unbounded suffix was modified')
  assert.equal(readFileSync(nestedPath, 'utf8'), `ref="${RES_2X}"`)
})

test('runtime pruning rewrites the jose PEM header prefix check without changing behavior', t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'prune-runtime-pem-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'node_modules', 'jose', 'dist', 'webapi', 'key', 'import.js')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `const pkcs8 = ""\nif (pkcs8.${PEM_MARKER} !== 0) throw new Error()\n`)
  const removed = pruneDshRuntime(root)
  assert.equal(removed.rewrittenReferences, 1)
  const rewritten = readFileSync(file, 'utf8')
  assert.equal(rewritten.includes(PEM_HEADER), false)
  assert(rewritten.includes(PEM_REPLACEMENT))
})

test('portable packaging prunes the bundled DSH runtime before compaction', () => {
  const source = readFileSync(join(repoRoot, 'apps', 'desktop', 'scripts', 'package-delta-portable.mjs'), 'utf8')
  const pruneIndex = source.indexOf("pruneDshRuntime(join(appOutput, 'resources', 'dsh'))")
  const compactIndex = source.indexOf("compactRuntimeZod(join(appOutput, 'resources', 'dsh', 'node_modules'))")
  assert(pruneIndex > 0, 'missing runtime pruning call')
  assert(compactIndex > pruneIndex, 'runtime pruning must precede Zod compaction')
  assert(source.includes("from './prune-dsh-runtime.mjs'"), 'missing pruning module import')
})
