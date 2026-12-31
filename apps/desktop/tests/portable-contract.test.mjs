import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  assertRequiredChecksumMembers,
  checkChecksums,
  desktopAppFiles,
  nodeLicensePin,
  readNodeLicense,
  requiredChecksumMembers,
} from '../scripts/release-contract.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const desktopRoot = join(repoRoot, 'apps', 'desktop')

test('portable packaging writes the requested version to the generated application manifest', () => {
  const manifest = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8'))
  assert.equal(manifest.productName, 'Delta')
  assert.equal(Object.hasOwn(manifest, 'version'), false)
  assert.equal(Object.hasOwn(manifest, 'deltaReleaseVersion'), false)
  const source = readFileSync(join(desktopRoot, 'scripts', 'package-delta-portable.mjs'), 'utf8')
  assert.match(source, /\.\.\.desktopManifest,\s*version: releaseVersion,/)
  assert.match(source, /version: releaseVersion,\s*deltaReleaseVersion: releaseVersion,/)
})

test('the Windows release declares pnpm and can bootstrap on a clean GitHub runner', () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, '.github', 'release.manifest.json'), 'utf8'))
  const build = manifest.builds.find(entry => entry.id === 'windows-x64')
  assert.ok(build.build_tools.includes('pnpm'))
  assert.equal(build.packaging.versioned_archive, true)
  assert.equal(Object.hasOwn(build.packaging, 'archive_name'), false)
  assert.equal(build.assets[0], 'Delta-win-x64.zip')
  const script = readFileSync(join(repoRoot, build.script), 'utf8')
  assert.match(script, /\$hostedBuild = .*\$env:GITHUB_ACTIONS -eq 'true'/)
  assert.match(script, /elseif \(-not \$effectiveSource -and \$hostedBuild\)/)
  assert.match(script, /if \(\$hostedBuild\) \{\s+\$nodeArchive =/)
  assert.match(script, /'--lock', \(Join-Path \$repoRoot 'engine\\lock\.json'\)/)
  assert.match(script, /'--decisions', \(Join-Path \$repoRoot 'engine\\upstream-decisions\.json'\)/)
})

test('the desktop entry reports a development build without assigning a release version', () => {
  const entry = join(desktopRoot, 'resources', 'app', 'main.mjs')
  const result = execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8' })
  assert.equal(result.trim(), 'Delta (development)')
})

test('portable packaging script keeps the reviewed VERSION metadata contract', () => {
  const source = readFileSync(join(desktopRoot, 'scripts', 'package-delta-portable.mjs'), 'utf8')
  const start = source.indexOf("writeFileSync(join(otherOutput, 'VERSION.json')")
  const end = source.indexOf("writeFileSync(join(otherOutput, 'README.md')", start)
  assert(start >= 0 && end > start)
  const metadata = source.slice(start, end)
  for (const required of [
    "product: 'Delta'",
    'version: releaseVersion',
    'sourceCommit,',
    'sourceDirty:',
    "platform: 'win32-x64'",
  ]) {
    assert(metadata.includes(required), `missing metadata field: ${required}`)
  }
  assert.equal(/\bharnessSource\s*[:,]/.test(metadata), false)
})

test('portable verifier keeps central contract markers and avoids duplicate extraction', () => {
  const source = readFileSync(join(desktopRoot, 'scripts', 'verify-delta-release.mjs'), 'utf8')
  for (const required of [
    'process.env.RELEASE_EXTRACTED_DIR',
    "metadata.product !== 'Delta'",
    'metadata.version !== values.version',
    "metadata.platform !== 'win32-x64'",
    'metadata.sourceCommit',
    "typeof metadata.sourceDirty !== 'boolean'",
    'runtime.package_manifest_sha256 !== lock.source.package_manifest_sha256',
    'runtime.source_install_tree_sha256 !== lock.source.install_tree_sha256',
  ]) {
    assert(source.includes(required), `missing verifier contract marker: ${required}`)
  }
  assert.equal(/\btar\.exe\b|\b7z\.exe\b|['"]-xf['"]|['"]-tf['"]/.test(source), false)
})

test('portable packaging binds every DSH runtime source digest to the engine lock', () => {
  const source = readFileSync(join(desktopRoot, 'scripts', 'package-delta-portable.mjs'), 'utf8')
  for (const required of [
    'stamp.tarball_integrity !== engineLockDocument.source?.tarball_integrity',
    'stamp.package_manifest_sha256 !== engineLockDocument.source?.package_manifest_sha256',
    'stamp.source_install_tree_sha256 !== engineLockDocument.source?.install_tree_sha256',
    'stamp.patches_manifest_sha256 !== digest(patchBytes)',
  ]) {
    assert(source.includes(required), `missing runtime source binding: ${required}`)
  }
})

test('portable staging covers every compiled desktop module', () => {
  const app = join(desktopRoot, 'resources', 'app')
  for (const source of readdirSync(app).filter(name => /\.[mc]ts$/.test(name))) {
    const output = source.replace(/ts$/, 'js')
    assert.ok(desktopAppFiles.includes(output), `Missing desktop module: ${output}`)
    assert.ok(existsSync(join(app, output)), `Missing compiled file: ${output}`)
  }
})

test('release scripts and launcher sources exist', () => {
  for (const relativePath of [
    'apps/desktop/scripts/build-delta-release.ps1',
    'apps/desktop/scripts/install-electron-runtime.mjs',
    'apps/desktop/scripts/package-delta-portable.mjs',
    'apps/desktop/scripts/verify-delta-release.mjs',
    'apps/desktop/tests/native-launcher-smoke.mjs',
    'apps/desktop/host/DeltaLauncher.cs',
    'apps/desktop/resources/app/main.mjs',
    'apps/desktop/resources/app/electron-main.mjs',
    'apps/desktop/resources/app/preload.cjs',
    'apps/desktop/resources/app/desktop-runtime.mjs',
  ]) {
    assert.equal(existsSync(join(repoRoot, ...relativePath.split('/'))), true, `missing ${relativePath}`)
  }
})

test('portable launcher is windowed and reports desktop startup failures', () => {
  const packager = readFileSync(join(desktopRoot, 'scripts', 'package-delta-portable.mjs'), 'utf8')
  const launcher = readFileSync(join(desktopRoot, 'host', 'DeltaLauncher.cs'), 'utf8')
  const electron = readFileSync(join(desktopRoot, 'resources', 'app', 'electron-main.mjs'), 'utf8')
  const smoke = readFileSync(join(desktopRoot, 'tests', 'native-launcher-smoke.mjs'), 'utf8')
  assert.match(packager, /\/target:exe/)
  assert.match(packager, /\/win32icon:\$\{brandIcon\}/)
  assert.match(packager, /copyFileSync\(brandIcon, join\(appOutput, 'resources', 'delta\.ico'\)\)/)
  assert.match(launcher, /HidePrivateConsole\(\)/)
  assert.match(launcher, /CreateNoWindow = args\.Length == 0/)
  assert.match(launcher, /MessageBox\(IntPtr\.Zero/)
  assert.match(launcher, /Console\.Error\.WriteLine\(message\)/)
  assert.match(launcher, /if \(process\.ExitCode == 0 \|\| !desktopLaunch\) return process\.ExitCode/)
  assert.match(electron, /process\.exitCode = 1/)
  assert.match(electron, /\{ icon: brandIconPath \}/)
  assert.match(electron, /join\(dirname\(appResources\), 'delta\.ico'\)/)
  assert.match(smoke, /ExtractAssociatedIcon/)
  assert.match(smoke, /HasWindowIcon/)
})

test('packaging applies Delta branding to the bundled DSH Web frontend', () => {
  const packager = readFileSync(join(desktopRoot, 'scripts', 'package-delta-portable.mjs'), 'utf8')
  const brander = readFileSync(join(desktopRoot, 'scripts', 'apply-delta-web-brand.mjs'), 'utf8')
  for (const required of [
    "distDirectory: join(appOutput, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist')",
    'brandDirectory: join(repoRoot, \'resources\', \'brand\')',
    "layoutBundlePath: join(appOutput, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-layout', 'lib', 'client.js')",
    'productName: desktopManifest.productName',
  ]) {
    assert(packager.includes(required), `missing DSH branding integration: ${required}`)
  }
  assert.match(brander, /delta-favicon\.ico/)
  assert.match(brander, /delta-logo-256x256\.png/)
  assert.match(brander, /delta-logo-512x512\.png/)
  assert.match(brander, /manifest\.short_name = productName/)
})

test('portable staging includes pinned Node and checksummed Electron licenses', () => {
  const version = readFileSync(join(repoRoot, '.node-version'), 'utf8').trim()
  assert.equal(nodeLicensePin.version, version)
  const packager = readFileSync(join(desktopRoot, 'scripts', 'package-delta-portable.mjs'), 'utf8')
  const verifier = readFileSync(join(desktopRoot, 'scripts', 'verify-delta-release.mjs'), 'utf8')
  const activeVerifier = verifier
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
  assert.throws(() => readNodeLicense(join(repoRoot, '.node-version'), version), /DELTA_VERIFY_NODE_LICENSE_MISMATCH/)
  assert.match(packager, /readNodeLicense\(licensePath, expectedNode\)/)
  assert.match(packager, /writeFileSync\(join\(appOutput, 'runtime', 'LICENSE'\), nodeLicense\)/)
  assert.match(activeVerifier, /await checkChecksums\(extracted\)/)
  for (const path of ['App/runtime/LICENSE', 'App/LICENSE', 'App/LICENSES.chromium.html']) {
    assert(requiredChecksumMembers.includes(path), `missing required checksum: ${path}`)
    const seenWithoutLicense = new Set(requiredChecksumMembers.filter(member => member !== path))
    assert.throws(
      () => assertRequiredChecksumMembers(seenWithoutLicense),
      error => error.message === `DELTA_VERIFY_CHECKSUM_REQUIRED:${path}`,
    )
  }
  assert.match(activeVerifier, /readNodeLicense\(join\(root, 'App', 'runtime', 'LICENSE'\), expectedNode\)/)
})

test('portable checksum verifier rejects each missing runtime license entry', async t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  for (const missing of ['App/runtime/LICENSE', 'App/LICENSE', 'App/LICENSES.chromium.html']) {
    const root = mkdtempSync(join(workRoot, 'release-checksum-contract-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const members = requiredChecksumMembers.filter(member => member !== missing)
    members.push('App/checksum-fixture-a', 'App/checksum-fixture-b', 'App/checksum-fixture-c')
    const lines = members.map(member => {
      const path = join(root, ...member.split('/'))
      mkdirSync(dirname(path), { recursive: true })
      const content = Buffer.from(`fixture:${member}`)
      writeFileSync(path, content)
      const digest = createHash('sha256').update(content).digest('hex')
      return `${digest}  ${member}`
    })
    const other = join(root, 'Other')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`)
    await assert.rejects(
      checkChecksums(root),
      error => error.message === `DELTA_VERIFY_CHECKSUM_REQUIRED:${missing}`,
    )
  }
})

test('portable checksum verifier rejects unlisted application files', async t => {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'release-checksum-extra-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const lines = [...requiredChecksumMembers, 'App/checksum-fixture-a', 'App/checksum-fixture-b'].map(member => {
    const path = join(root, ...member.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    const content = Buffer.from(`fixture:${member}`)
    writeFileSync(path, content)
    return `${createHash('sha256').update(content).digest('hex')}  ${member}`
  })
  writeFileSync(join(root, 'Other', 'SHA256SUMS.txt'), `${lines.join('\n')}\n`)
  const extra = join(root, 'App', 'unlisted.mjs')
  writeFileSync(extra, 'unexpected')
  await assert.rejects(checkChecksums(root), /DELTA_VERIFY_CHECKSUM_UNEXPECTED_FILE:App\/unlisted\.mjs/)
})

test('portable build generates and tests product entrypoints and excludes TypeScript implementation', () => {
  const source = readFileSync(join(desktopRoot, 'scripts', 'package-delta-portable.mjs'), 'utf8')
  const generate = source.indexOf("join(repoRoot, 'scripts', 'product-types.mjs'), '--write'")
  const test = source.indexOf("'--test', '--test-concurrency=1'")
  const assemble = source.indexOf("cloneDirectory(join(repoRoot, 'packages', 'delta-core', 'src')")
  assert(generate >= 0 && generate < test && test < assemble)
  for (const name of ['delta-core', 'delta-runtime', 'delta-adapter-dsh']) {
    const line = source.split('\n').find(line => line.startsWith(`cloneDirectory(join(repoRoot, 'packages', '${name}', 'src')`))
    assert(line?.includes(String.raw`name => !/\.[mc]ts$/.test(name)`), name)
  }
})
