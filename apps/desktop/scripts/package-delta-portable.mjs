/**
 * Stage the Windows x64 portable Delta package for central assembly.
 * Creates <output-dir>/.packaging/{recipe.json,app,other,Delta.exe}. Central assembly adds the
 * prefixed product root, empty Data directory, refreshed SHA256SUMS.txt, and ZIP archive.
 *
 * Usage: node apps/desktop/scripts/package-delta-portable.mjs --output-dir <dir> --version <version>
 *          --dsh-runtime <strict-runtime-root> [--target x86_64-pc-windows-msvc]
 */
import { readRuntimeInputs } from '../../../scripts/runtime-inputs.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readNodeLicense } from './release-contract.mjs'
import { compactRuntimeZod } from './compact-runtime-zod.mjs'
import { pruneDshRuntime } from './prune-dsh-runtime.mjs'
import { applyDeltaWebBranding } from './apply-delta-web-brand.mjs'
import { applyDeltaDesktopUi } from './apply-delta-desktop-ui.mjs'

const args = process.argv.slice(2)
function option(name, fallback) {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
  return value
}
const required = name => {
  const value = option(name)
  if (!value) throw new Error(`Missing ${name}`)
  return value
}
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const desktopRoot = join(repoRoot, 'apps', 'desktop')
const outputDir = resolve(required('--output-dir'))
const releaseVersion = required('--version')
const target = option('--target', 'x86_64-pc-windows-msvc')
const dshRuntime = resolve(required('--dsh-runtime'))
const electronDist = join(desktopRoot, 'node_modules', 'electron', 'dist')
const staging = join(outputDir, '.packaging')
const appOutput = join(staging, 'app')
const otherOutput = join(staging, 'other')
const launcherOutput = join(staging, 'Delta.exe')
const brandIcon = join(repoRoot, 'resources', 'brand', 'delta.ico')

function fail(message) {
  throw new Error(message)
}
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} failed with exit ${result.status}: ${(result.stderr || result.stdout || '').trim().slice(-800)}`)
  }
  return result
}
function linkOrCopy(source, destination) {
  try {
    linkSync(source, destination)
  } catch {
    copyFileSync(source, destination)
  }
}
function cloneDirectory(source, destination, includeFile = () => true) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) cloneDirectory(from, to, includeFile)
    else if (includeFile(entry.name)) linkOrCopy(from, to)
  }
}
function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

if (target !== 'x86_64-pc-windows-msvc') fail(`Unsupported target: ${target}`)
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.[1-9]\d*)?$/.test(releaseVersion)) {
  fail(`Invalid release version: ${releaseVersion}`)
}
const desktopManifest = JSON.parse(readFileSync(join(repoRoot, 'apps', 'desktop', 'package.json'), 'utf8'))
if (desktopManifest.deltaReleaseVersion !== releaseVersion) {
  fail(`Release version mismatch: package.json declares ${desktopManifest.deltaReleaseVersion}`)
}
const expectedNode = readFileSync(join(repoRoot, '.node-version'), 'utf8').trim()
const actualNode = run(process.execPath, ['--version']).stdout.trim().replace(/^v/, '')
if (actualNode !== expectedNode) fail(`Node version mismatch: project=${expectedNode} running=${actualNode}`)
// Strictly check and regenerate the product entries before any staging.
run(process.execPath, [join(repoRoot, 'scripts', 'product-types.mjs'), '--write'], { cwd: repoRoot, stdio: 'inherit' })
const licensePath = option('--node-license', process.env.DELTA_NODE_LICENSE || join(dirname(process.execPath), 'LICENSE'))
if (!existsSync(licensePath)) fail('Set DELTA_NODE_LICENSE to LICENSE from the pinned Node win-x64 ZIP.')
const nodeLicense = readNodeLicense(licensePath, expectedNode)
if (!existsSync(brandIcon)) fail('Delta Windows icon is missing.')
for (const requiredPath of [
  join(dshRuntime, 'package', 'lib', 'bin.js'),
  join(dshRuntime, 'node_modules'),
  join(dshRuntime, 'runtime.json'),
]) {
  if (!existsSync(requiredPath)) fail(`Prepared DSH runtime is incomplete: ${requiredPath}`)
}

const engineLockDocument = readRuntimeInputs(join(repoRoot, 'engine', 'lock.json'))
const engineLock = engineLockDocument.engine
const patchRoot = join(repoRoot, 'engine', 'dsh-patches', engineLock.version)
const patchBytes = readFileSync(join(patchRoot, 'manifest.json'))
const stamp = JSON.parse(readFileSync(join(dshRuntime, 'runtime.json'), 'utf8'))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
if (stamp.engine_commit !== engineLock.commit
  || stamp.tarball_integrity !== engineLockDocument.source?.tarball_integrity
  || stamp.package_manifest_sha256 !== engineLockDocument.source?.package_manifest_sha256
  || stamp.source_install_tree_sha256 !== engineLockDocument.source?.install_tree_sha256
  || stamp.patches_manifest_sha256 !== digest(patchBytes)) {
  fail('Rebuild the runtime against the locked engine and current patch manifest.')
}
const sessionPatch = JSON.parse(patchBytes).patches.find(entry => entry.target === '@deepseek-ai/dsh-api-session-controller')
if (!sessionPatch) fail('Missing native session adapter patch.')
const patchData = readFileSync(join(patchRoot, sessionPatch.file))
if (digest(patchData) !== sessionPatch.sha256) fail('Session adapter patch digest mismatch.')
for (const file of JSON.parse(patchData).files) {
  const source = join(dshRuntime, 'node_modules', sessionPatch.target, file.path)
  if (digest(readFileSync(source)) !== file.patched_sha256) fail('Native session controller digest mismatch.')
}

// Exercise the generated files against the locked, prepared runtime before copying them.
run(process.execPath, [
  '--test', '--test-concurrency=1', 'packages/*/test/*.test.mjs', 'apps/desktop/tests/*.test.mjs',
], {
  cwd: repoRoot, stdio: 'inherit',
  env: { ...process.env, DELTA_DSH_CANDIDATE_ROOT: join(dshRuntime, 'package') },
})
run(process.execPath, [join(desktopRoot, 'scripts', 'install-electron-runtime.mjs')], { cwd: desktopRoot })
if (!existsSync(join(electronDist, 'electron.exe'))) fail('Electron Windows x64 runtime is missing.')

const git = gitArgs => run('git', gitArgs, { cwd: repoRoot }).stdout.trim()
const sourceCommit = option('--source-commit') ?? git(['rev-parse', 'HEAD'])
if (!/^[a-f0-9]{40}$/.test(sourceCommit)) fail(`Invalid source commit: ${sourceCommit}`)
const providedSourceDirty = option('--source-dirty')
const statusOutput = providedSourceDirty === undefined
  ? git(['status', '--porcelain'])
  : providedSourceDirty
const sourceDirty = Boolean(statusOutput && statusOutput !== 'false')

if (existsSync(staging)) rmSync(staging, { recursive: true, force: true })
mkdirSync(appOutput, { recursive: true })
mkdirSync(otherOutput, { recursive: true })
mkdirSync(join(appOutput, 'runtime'), { recursive: true })
mkdirSync(join(appOutput, 'resources', 'app', 'lib', 'delta-runtime'), { recursive: true })
mkdirSync(join(appOutput, 'resources', 'dsh'), { recursive: true })

cloneDirectory(electronDist, appOutput)
copyFileSync(process.execPath, join(appOutput, 'runtime', 'node.exe'))
writeFileSync(join(appOutput, 'runtime', 'LICENSE'), nodeLicense)
for (const file of ['main.mjs', 'electron-main.mjs', 'desktop-runtime.mjs', 'preload.cjs', 'workspace.css']) {
  copyFileSync(join(desktopRoot, 'resources', 'app', file), join(appOutput, 'resources', 'app', file))
}
writeFileSync(join(appOutput, 'resources', 'app', 'package.json'), `${JSON.stringify({
  ...desktopManifest,
  main: 'electron-main.mjs',
}, null, 2)}\n`)
cloneDirectory(join(repoRoot, 'packages', 'delta-runtime', 'src'), join(appOutput, 'resources', 'app', 'lib', 'delta-runtime', 'src'), name => !/\.[mc]ts$/.test(name))
copyFileSync(join(repoRoot, 'packages', 'delta-runtime', 'package.json'), join(appOutput, 'resources', 'app', 'lib', 'delta-runtime', 'package.json'))
cloneDirectory(join(repoRoot, 'packages', 'delta-core', 'src'), join(appOutput, 'resources', 'app', 'lib', 'delta-core', 'src'), name => !/\.[mc]ts$/.test(name))
copyFileSync(join(repoRoot, 'packages', 'delta-core', 'package.json'), join(appOutput, 'resources', 'app', 'lib', 'delta-core', 'package.json'))
cloneDirectory(join(repoRoot, 'packages', 'delta-adapter-dsh', 'src'), join(appOutput, 'resources', 'app', 'lib', 'delta-adapter-dsh', 'src'), name => !/\.[mc]ts$/.test(name))
copyFileSync(join(repoRoot, 'packages', 'delta-adapter-dsh', 'package.json'), join(appOutput, 'resources', 'app', 'lib', 'delta-adapter-dsh', 'package.json'))

// Compiled source maps are useful for development and omitted from portable releases.
const isRuntimeFile = name => !/\.(?:[cm]?js|[cm]?ts)\.map$/.test(name)
cloneDirectory(join(dshRuntime, 'package'), join(appOutput, 'resources', 'dsh'), isRuntimeFile)
cloneDirectory(join(dshRuntime, 'node_modules'), join(appOutput, 'resources', 'dsh', 'node_modules'), isRuntimeFile)
pruneDshRuntime(join(appOutput, 'resources', 'dsh'))
compactRuntimeZod(join(appOutput, 'resources', 'dsh', 'node_modules'))
copyFileSync(join(dshRuntime, 'runtime.json'), join(appOutput, 'resources', 'dsh', 'runtime.json'))
copyFileSync(brandIcon, join(appOutput, 'resources', 'delta.ico'))
applyDeltaWebBranding({
  distDirectory: join(appOutput, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist'),
  brandDirectory: join(repoRoot, 'resources', 'brand'),
  layoutBundlePath: join(appOutput, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-layout', 'lib', 'client.js'),
  productName: desktopManifest.productName,
})
applyDeltaDesktopUi({
  sidebarBundlePath: join(appOutput, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-sidebar', 'lib', 'client.js'),
  conversationBundlePath: join(appOutput, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-conversation', 'lib', 'client.js'),
  accountBundlePath: join(appOutput, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-settings-account', 'lib', 'client.js'),
})

const csc = process.env.DELTA_CSC || 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
if (!existsSync(csc)) fail(`C# compiler is missing: ${csc}`)
run(csc, [
  '/nologo', '/optimize+', '/target:exe', '/platform:x64', `/out:${launcherOutput}`, `/win32icon:${brandIcon}`,
  join(repoRoot, 'apps', 'desktop', 'host', 'DeltaLauncher.cs'),
])
copyFileSync(launcherOutput, join(appOutput, 'delta.exe'))
writeFileSync(join(appOutput, 'delta.cmd'), [
  '@echo off',
  'setlocal',
  '"%~dp0runtime\\node.exe" "%~dp0resources\\app\\main.mjs" %*',
  'exit /b %ERRORLEVEL%',
  '',
].join('\r\n'))

function buildAsarHeader(node, prefix, entries) {
  const files = {}
  for (const entry of entries) {
    const parts = entry.relative.split('/')
    let cursor = files
    for (let index = 0; index < parts.length - 1; index++) {
      cursor[parts[index]] ??= { files: {} }
      cursor = cursor[parts[index]].files
    }
    cursor[parts[parts.length - 1]] = { size: entry.bytes.length, offset: String(entry.offset) }
  }
  return files
}
function writeAppAsar(destination) {
  const sourceRoot = join(appOutput, 'resources', 'app')
  const files = []
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else files.push({ relative: relative(sourceRoot, path).split(sep).join('/'), bytes: readFileSync(path) })
    }
  }
  visit(sourceRoot)
  let offset = 0
  for (const file of files) {
    file.offset = offset
    offset += file.bytes.length
  }
  const headerJson = Buffer.from(JSON.stringify({ files: buildAsarHeader(null, '', files) }), 'utf8')
  const alignedJson = Buffer.alloc(Math.ceil(headerJson.length / 4) * 4)
  headerJson.copy(alignedJson)
  const payloadSize = 4 + alignedJson.length
  const headerPickle = Buffer.alloc(4 + payloadSize)
  headerPickle.writeUInt32LE(payloadSize, 0)
  headerPickle.writeUInt32LE(headerJson.length, 4)
  alignedJson.copy(headerPickle, 8)
  const sizePickle = Buffer.alloc(8)
  sizePickle.writeUInt32LE(4, 0)
  sizePickle.writeUInt32LE(headerPickle.length, 4)
  writeFileSync(destination, Buffer.concat([sizePickle, headerPickle, ...files.map(file => file.bytes)]))
}
writeAppAsar(join(appOutput, 'resources', 'app.asar'))

copyFileSync(join(repoRoot, 'LICENSE'), join(otherOutput, 'LICENSE'))
copyFileSync(join(repoRoot, 'THIRD_PARTY_NOTICES.md'), join(otherOutput, 'THIRD_PARTY_NOTICES.md'))
copyFileSync(join(repoRoot, 'docs', 'delta', 'portable', 'UPGRADE.md'), join(otherOutput, 'UPGRADE.md'))

writeFileSync(join(otherOutput, 'VERSION.json'), `${JSON.stringify({
  product: 'Delta',
  version: releaseVersion,
  sourceCommit,
  sourceDirty: Boolean(sourceDirty),
  platform: 'win32-x64',
}, null, 2)}\n`)
writeFileSync(join(otherOutput, 'README.md'), readFileSync(join(repoRoot, 'docs', 'delta', 'portable', 'README.md')))

function listFiles(root) {
  const result = []
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else result.push(path)
    }
  }
  visit(root)
  return result
}
const checksumEntries = []
const checksumSources = []
for (const file of listFiles(appOutput)) {
  const entry = [`App/${relative(appOutput, file).split(sep).join('/')}`]
  checksumEntries.push(entry)
  checksumSources.push({ entry, file })
}
for (const file of listFiles(otherOutput)) {
  const path = `Other/${relative(otherOutput, file).split(sep).join('/')}`
  if (path === 'Other/SHA256SUMS.txt') continue
  const entry = [path]
  checksumEntries.push(entry)
  checksumSources.push({ entry, file })
}
let checksumIndex = 0
async function checksumWorker() {
  for (;;) {
    const index = checksumIndex++
    if (index >= checksumSources.length) return
    const { entry, file } = checksumSources[index]
    entry.push(createHash('sha256').update(await readFile(file)).digest('hex'))
  }
}
await Promise.all(Array.from({ length: 32 }, () => checksumWorker()))
checksumEntries.sort(([left], [right]) => left.localeCompare(right))
writeFileSync(join(otherOutput, 'SHA256SUMS.txt'), `${checksumEntries.map(([path, digest]) => `${digest}  ${path}`).join('\n')}\n`)

writeFileSync(join(staging, 'recipe.json'), `${JSON.stringify({
  output: 'Delta-win-x64.zip',
  launcher: 'Delta.exe',
  app: 'app',
  other: 'other',
}, null, 2)}\n`)

console.log(JSON.stringify({
  status: 'PASS',
  packaging_root: staging,
  version: releaseVersion,
  target,
  app_entries: checksumEntries.length,
  launcher_sha256: sha256File(launcherOutput),
}, null, 2))
