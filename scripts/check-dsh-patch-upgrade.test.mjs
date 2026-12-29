import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const upgradeScript = join(repoRoot, 'scripts', 'check-dsh-patch-upgrade.mjs')
const applyScript = join(repoRoot, 'scripts', 'apply-dsh-patches.mjs')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const OLD_VERSION = '1.0.0'
const NEW_VERSION = '2.0.0'

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function createFixture() {
  const root = mkdtempSync(join(repoRoot, '.work', 'patch-upgrade-test-'))
  const oldPatches = join(root, 'old-patches')
  const source = join(root, 'new-source')
  const lockPath = join(root, 'lock.json')
  const patches = [
    {
      schema_version: 1,
      patch_id: 'demo-1.0.0-prune-01',
      order: 1,
      target: '@scope/demo',
      version: OLD_VERSION,
      reason: 'Remove telemetry dependency for 1.0.0.',
      risk: 'Requires the matching 1.0.0 bundle.',
      impact: 'Telemetry dependency and row are absent.',
      upstream_status: 'not-submitted (upstream 1.0.0 still declares it)',
      exit_condition: 'Remove after upstream 1.0.0 makes the dependency optional.',
      tests: ['config check for 1.0.0'],
      absent_after: ['@scope/telemetry-pkg', 'demo-telemetry-row'],
      files: [
        {
          path: 'package.json',
          baseline_sha256: '0'.repeat(64),
          patched_sha256: '1'.repeat(64),
          edits: [
            { file: 'package.json', find: '    "@scope/telemetry-pkg": "1.0.0",\n', replace: '' },
          ],
        },
        {
          path: 'config.yml',
          baseline_sha256: '2'.repeat(64),
          patched_sha256: '3'.repeat(64),
          edits: [
            { file: 'config.yml', find: "  - id: demo-telemetry-row\n    name: '@scope/telemetry-pkg'\n\n", replace: '' },
          ],
        },
      ],
    },
    {
      schema_version: 1,
      patch_id: 'other-1.0.0-remove-header-02',
      order: 2,
      target: '@scope/other',
      version: OLD_VERSION,
      reason: 'Remove demo identity header for 1.0.0.',
      risk: 'Header may be required by 1.0.0 peers.',
      impact: 'No identity header is sent.',
      upstream_status: 'not-submitted (upstream 1.0.0 still sends it)',
      exit_condition: 'Remove when upstream 1.0.0 offers a privacy-preserving option.',
      tests: ['request headers'],
      absent_after: ['@scope/telemetry-pkg', 'resolveDemoId', 'x-demo-id'],
      files: [
        {
          path: 'package.json',
          baseline_sha256: '4'.repeat(64),
          patched_sha256: '5'.repeat(64),
          edits: [
            { file: 'package.json', find: '    "@scope/telemetry-pkg": "1.0.0",\n', replace: '' },
          ],
        },
        {
          path: 'lib/index.js',
          baseline_sha256: '6'.repeat(64),
          patched_sha256: '7'.repeat(64),
          edits: [
            { file: 'lib/index.js', find: 'import { resolveDemoId } from "@scope/telemetry-pkg";\n', replace: '' },
            { file: 'lib/index.js', find: '    "x-demo-id": resolveDemoId(),\n', replace: '' },
          ],
        },
      ],
    },
  ]
  const manifestPatches = []
  for (const [index, patch] of patches.entries()) {
    const file = `${String(index + 1).padStart(2, '0')}-${index === 0 ? 'prune' : 'remove-header'}.json`
    const text = `${JSON.stringify(patch, null, 2)}\n`
    mkdirSync(oldPatches, { recursive: true })
    writeFileSync(join(oldPatches, file), text)
    manifestPatches.push({
      order: patch.order,
      patch_id: patch.patch_id,
      file,
      sha256: hash(text),
      target: patch.target,
      target_version: patch.version,
    })
  }
  writeJson(join(oldPatches, 'manifest.json'), {
    schema_version: 1,
    engine: `dsh-v${OLD_VERSION}`,
    version: OLD_VERSION,
    patches: manifestPatches,
  })
  writeJson(join(source, '@scope/demo/package.json'), {
    name: '@scope/demo',
    version: NEW_VERSION,
    dependencies: {
      '@scope/telemetry-pkg': NEW_VERSION,
      '@scope/keep': NEW_VERSION,
    },
  })
  mkdirSync(join(source, '@scope/demo'), { recursive: true })
  writeFileSync(join(source, '@scope/demo/config.yml'), "plugins:\n  - id: keep\n    name: '@scope/keep'\n\n  - id: demo-telemetry-row\n    name: '@scope/telemetry-pkg'\n\n")
  writeJson(join(source, '@scope/other/package.json'), {
    name: '@scope/other',
    version: NEW_VERSION,
    dependencies: {
      '@scope/telemetry-pkg': NEW_VERSION,
      '@scope/keep': NEW_VERSION,
    },
  })
  mkdirSync(join(source, '@scope/other/lib'), { recursive: true })
  writeFileSync(join(source, '@scope/other/lib/index.js'), 'import { resolveDemoId } from "@scope/telemetry-pkg";\nexport function headers() {\n  return {\n    "x-demo-id": resolveDemoId(),\n  };\n}\n')
  writeJson(lockPath, { schema_version: 1, engine: { ref: `dsh-v${NEW_VERSION}`, version: NEW_VERSION } })
  return { root, oldPatches, source, lockPath }
}

function run(script, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: repoRoot, encoding: 'utf8' })
}

test('rebases a prior patch set to a new version and applies the fresh patches', () => {
  const fixture = createFixture()
  try {
    const outDir = join(fixture.root, 'new-patches')
    const result = run(upgradeScript, [
      '--lock', fixture.lockPath,
      '--source', fixture.source,
      '--from-dir', fixture.oldPatches,
      '--out-dir', outDir,
      '--write',
    ])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const report = JSON.parse(result.stdout)
    assert.equal(report.status, 'PASS')
    assert.equal(report.from, OLD_VERSION)
    assert.equal(report.to, NEW_VERSION)
    assert.equal(report.manual.length, 0)
    assert.equal(report.rebasable.length, 2)
    assert.equal(report.written, outDir)

    const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))
    assert.equal(manifest.version, NEW_VERSION)
    assert.equal(manifest.engine, `dsh-v${NEW_VERSION}`)
    assert.equal(manifest.rebased_from, OLD_VERSION)
    assert.deepEqual(manifest.patches.map(item => item.file), ['01-prune.json', '02-remove-header.json'])
    const patch = JSON.parse(readFileSync(join(outDir, '01-prune.json'), 'utf8'))
    assert.equal(patch.patch_id, 'demo-2.0.0-prune-01')
    assert.equal(patch.version, NEW_VERSION)
    assert.equal(patch.risk, 'Requires the matching 2.0.0 bundle.')
    assert.equal(patch.files[0].edits[0].find, '    "@scope/telemetry-pkg": "2.0.0",\n')
    assert.equal(patch.files[0].baseline_sha256, hash(readFileSync(join(fixture.source, '@scope/demo/package.json'))))

    const output = join(fixture.root, 'patched-node-modules')
    const applied = run(applyScript, [
      '--lock', fixture.lockPath,
      '--source', fixture.source,
      '--output', output,
      '--patches', outDir,
    ])
    assert.equal(applied.status, 0, applied.stderr)
    const applyReport = JSON.parse(applied.stdout)
    assert.equal(applyReport.status, 'PASS')
    assert.equal(applyReport.version, NEW_VERSION)
    const demoPackage = readFileSync(join(output, '@scope/demo/package.json'), 'utf8')
    assert.equal(demoPackage.includes('@scope/telemetry-pkg'), false)
    assert.equal(JSON.parse(demoPackage).version, NEW_VERSION)
    const demoConfig = readFileSync(join(output, '@scope/demo/config.yml'), 'utf8')
    assert.equal(demoConfig.includes('demo-telemetry-row'), false)
    const otherIndex = readFileSync(join(output, '@scope/other/lib/index.js'), 'utf8')
    assert.equal(otherIndex.includes('resolveDemoId'), false)
    assert.equal(otherIndex.includes('x-demo-id'), false)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('requires manual rework when an edit anchor or target version changed', () => {
  const fixture = createFixture()
  try {
    const config = join(fixture.source, '@scope/demo/config.yml')
    writeFileSync(config, readFileSync(config, 'utf8').replace('demo-telemetry-row', 'demo-telemetry-row-v2'))
    const outDir = join(fixture.root, 'new-patches')
    const result = run(upgradeScript, [
      '--lock', fixture.lockPath,
      '--source', fixture.source,
      '--from-dir', fixture.oldPatches,
      '--out-dir', outDir,
      '--write',
    ])
    assert.equal(result.status, 1)
    const report = JSON.parse(result.stdout)
    assert.equal(report.status, 'REBASE_REQUIRED')
    assert.equal(report.written, null)
    assert(report.manual.some(item => item.includes('anchor count 0')))
    assert.equal(existsSync(outDir), false)

    writeJson(join(fixture.source, '@scope/other/package.json'), {
      name: '@scope/other',
      version: '1.5.0',
      dependencies: { '@scope/telemetry-pkg': NEW_VERSION },
    })
    const mismatch = run(upgradeScript, [
      '--lock', fixture.lockPath,
      '--source', fixture.source,
      '--from-dir', fixture.oldPatches,
      '--out-dir', outDir,
    ])
    assert.equal(mismatch.status, 1)
    const mismatchReport = JSON.parse(mismatch.stdout)
    assert.equal(mismatchReport.status, 'REBASE_REQUIRED')
    assert(mismatchReport.manual.some(item => item.includes('package version 1.5.0 != 2.0.0')))
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('rejects tampered old patches, identical versions and existing output directories', () => {
  const fixture = createFixture()
  try {
    const oldPatch = join(fixture.oldPatches, '01-prune.json')
    const tampered = JSON.parse(readFileSync(oldPatch, 'utf8'))
    tampered.patch_id = 'tampered'
    writeFileSync(oldPatch, `${JSON.stringify(tampered, null, 2)}\n`)
    const tamperResult = run(upgradeScript, [
      '--lock', fixture.lockPath,
      '--source', fixture.source,
      '--from-dir', fixture.oldPatches,
    ])
    assert.notEqual(tamperResult.status, 0)
    assert.match(tamperResult.stderr, /Old patch digest mismatch/)

    const fixture2 = createFixture()
    try {
      const sameVersionLock = join(fixture2.root, 'old-lock.json')
      writeJson(sameVersionLock, { schema_version: 1, engine: { ref: `dsh-v${OLD_VERSION}`, version: OLD_VERSION } })
      const sameResult = run(upgradeScript, [
        '--lock', sameVersionLock,
        '--source', fixture2.source,
        '--from-dir', fixture2.oldPatches,
      ])
      assert.notEqual(sameResult.status, 0)
      assert.match(sameResult.stderr, /identical/)

      const outDir = join(fixture2.root, 'new-patches')
      mkdirSync(outDir)
      const existingResult = run(upgradeScript, [
        '--lock', fixture2.lockPath,
        '--source', fixture2.source,
        '--from-dir', fixture2.oldPatches,
        '--out-dir', outDir,
        '--write',
      ])
      assert.notEqual(existingResult.status, 0)
      assert.match(existingResult.stderr || existingResult.stdout, /already exists/)
    } finally {
      rmSync(fixture2.root, { recursive: true, force: true })
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})
