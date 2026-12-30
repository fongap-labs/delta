/**
 * Build the strict, patched DSH runtime tree used by Delta portable releases.
 * The output layout matches the verified install tree: <output>/package plus <output>/node_modules.
 * Packages whose authoritative decision is not KEEP are omitted recursively and versioned R2 patches
 * are applied through scripts/apply-dsh-patches.mjs. Existing output is never overwritten.
 *
 * Usage: node scripts/prepare-dsh-runtime.mjs --output <strict-root> [--source <install-root>]
 *          [--tarball <official-dsh.tgz>] [--cache-dir <dir>] [--lock <path>] [--decisions <path>]
 */
import { readRuntimeInputs } from './runtime-inputs.mjs'
import { npmRuntimeCommand } from './npm-runtime-command.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, rmdirSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findExcludedPackagePaths, hashInstallTree, isEscapingRelativePath } from './dsh-runtime-integrity.mjs'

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
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function safeRelative(file) {
  const segments = typeof file === 'string' ? file.replaceAll('\\', '/').split('/') : []
  if (typeof file !== 'string' || file.length === 0 || file.includes('\0') || isAbsolute(file)
    || segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.includes(':'))) {
    throw new Error(`Unsafe path: ${file}`)
  }
  return segments.join('/')
}
function isPathWithin(root, candidate) {
  const physicalRoot = realpathSync(resolve(root))
  let existing = resolve(candidate)
  const suffix = []
  while (!existsSync(existing)) {
    const parent = dirname(existing)
    if (parent === existing) throw new Error(`Cannot resolve physical path ancestor for output: ${candidate}`)
    suffix.unshift(basename(existing))
    existing = parent
  }
  const physicalCandidate = join(realpathSync(existing), ...suffix)
  const relativePath = relative(physicalRoot, physicalCandidate)
  return relativePath === '' || (!isAbsolute(relativePath) && !isEscapingRelativePath(relativePath))
}
function ensureOutputParent(root, parent) {
  let existing = resolve(parent)
  const missing = []
  while (!existsSync(existing)) {
    const next = dirname(existing)
    if (next === existing) throw new Error(`Cannot resolve output parent: ${parent}`)
    missing.unshift(basename(existing))
    existing = next
  }

  let current = realpathSync(existing)
  if (isPathWithin(root, current)) throw new Error('Output parent must be outside the verified install root')
  for (const name of missing) {
    const next = join(current, name)
    try {
      mkdirSync(next)
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
    current = realpathSync(next)
    if (isPathWithin(root, current)) throw new Error('Output parent must be outside the verified install root')
  }
  return current
}
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = `${result.stderr || ''}${result.stdout || ''}`.trim().slice(-1200)
    throw new Error(`${command} failed with exit ${result.status}: ${detail}`)
  }
  return result
}
function runNpm(npmArgs, options) {
  const command = npmRuntimeCommand(npmArgs)
  if (process.platform === 'win32' && !lstatSync(command.args[0]).isFile()) {
    throw new Error('Pinned Node npm CLI unavailable')
  }
  return run(command.executable, command.args, {
    ...options, timeout: command.timeout, killSignal: 'SIGKILL',
  })
}
function linkOrCopy(source, destination) {
  try {
    linkSync(source, destination)
  } catch {
    copyFileSync(source, destination)
  }
}
function cloneDirectory(source, destination, isExcluded) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') cloneNodeModules(from, to, isExcluded)
      else cloneDirectory(from, to, isExcluded)
    } else {
      linkOrCopy(from, to)
    }
  }
}
function cloneNodeModules(source, destination, isExcluded) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (!entry.isDirectory()) {
      linkOrCopy(from, to)
      continue
    }
    if (entry.name.startsWith('@')) {
      mkdirSync(to, { recursive: true })
      for (const nested of readdirSync(from, { withFileTypes: true })) {
        const nestedFrom = join(from, nested.name)
        const nestedTo = join(to, nested.name)
        if (!nested.isDirectory()) {
          linkOrCopy(nestedFrom, nestedTo)
          continue
        }
        if (isExcluded(`${entry.name}/${nested.name}`)) continue
        clonePackage(nestedFrom, nestedTo, isExcluded)
      }
    } else {
      if (isExcluded(entry.name)) continue
      clonePackage(from, to, isExcluded)
    }
  }
}
function clonePackage(source, destination, isExcluded) {
  cloneDirectory(source, destination, isExcluded)
}
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const lockPath = resolve(option('--lock', join(repoRoot, 'engine', 'lock.json')))
const decisionsPath = resolve(option('--decisions', join(repoRoot, 'engine', 'upstream-decisions.json')))
const lock = readRuntimeInputs(lockPath)
const version = lock.engine?.version
if (typeof version !== 'string' || lock.engine?.ref !== `dsh-v${version}`) {
  throw new Error('Engine lock identity is invalid')
}
const expectedIntegrity = String(lock.source?.tarball_integrity ?? '')
if (!/^sha256:[0-9a-f]{64}$/.test(expectedIntegrity)) throw new Error('Engine lock tarball integrity is invalid')
const expectedTarballHash = expectedIntegrity.slice('sha256:'.length)
const expectedPackageManifest = String(lock.source?.package_manifest_sha256 ?? '')
if (!/^sha256:[0-9a-f]{64}$/.test(expectedPackageManifest)) throw new Error('Engine lock package manifest digest is invalid')
const expectedInstallTree = String(lock.source?.install_tree_sha256 ?? '')
if (!/^sha256:[0-9a-f]{64}$/.test(expectedInstallTree)) throw new Error('Engine lock install tree digest is invalid')
const decisionsRaw = readFileSync(decisionsPath)
const decisions = JSON.parse(decisionsRaw.toString('utf8')).decisions
if (!decisions || typeof decisions !== 'object') throw new Error('Decision table is invalid')
const sourceArgument = option('--source')
const tarballArgument = option('--tarball')
if (sourceArgument && tarballArgument) throw new Error('Use either --source or --tarball, not both')
const excluded = new Set(Object.entries(decisions)
  .filter(([, item]) => item && ['DEFER', 'REJECT', 'REMOVE'].includes(item.decision))
  .map(([name]) => name))
const isExcluded = name => excluded.has(name)

let output = resolve(required('--output'))
if (existsSync(output)) throw new Error(`Output already exists: ${output}`)
const cacheDir = resolve(option('--cache-dir', join(repoRoot, '.work', 'dsh-runtime-build')))

function validateInstallRoot(root) {
  const packageJsonPath = join(root, 'package', 'package.json')
  const binPath = join(root, 'package', 'lib', 'bin.js')
  const modulesPath = join(root, 'node_modules')
  if (!existsSync(packageJsonPath) || !existsSync(binPath) || !existsSync(modulesPath)) {
    throw new Error(`Install root is incomplete: ${root}`)
  }
  const packageManifestBytes = readFileSync(packageJsonPath)
  const manifest = JSON.parse(packageManifestBytes.toString('utf8'))
  if (manifest.name !== '@deepseek-ai/dsh' || manifest.version !== version) {
    throw new Error(`Install root version mismatch: expected ${version}, got ${manifest.name}@${manifest.version}`)
  }
  if (`sha256:${hash(packageManifestBytes)}` !== expectedPackageManifest) {
    throw new Error(`Install root package manifest digest mismatch: expected ${expectedPackageManifest}`)
  }
  const tree = hashInstallTree(root)
  if (`sha256:${tree.sha256}` !== expectedInstallTree) {
    throw new Error(`Install root digest mismatch: expected ${expectedInstallTree}, got sha256:${tree.sha256}`)
  }
  return tree
}

function verifyTarballIntegrity(tarball) {
  const actualHash = hash(readFileSync(tarball))
  if (actualHash !== expectedTarballHash) throw new Error('Official tarball digest mismatch: expected ' + expectedTarballHash + ', got ' + actualHash)
}

function ensureInstallRoot() {
  if (sourceArgument) {
    const root = resolve(sourceArgument)
    return { root, tree: validateInstallRoot(root) }
  }
  const explicitTarball = tarballArgument ? resolve(tarballArgument) : null
  if (explicitTarball) verifyTarballIntegrity(explicitTarball)
  const installRoot = join(cacheDir, 'install-' + version)
  if (existsSync(join(installRoot, 'package', 'package.json')) && existsSync(join(installRoot, 'node_modules'))) {
    return { root: installRoot, tree: validateInstallRoot(installRoot) }
  }
  const archives = join(cacheDir, 'archives')
  mkdirSync(archives, { recursive: true })
  let tarball = explicitTarball
  if (!tarball) {
    const cached = join(archives, 'dsh-' + version + '.tgz')
    if (existsSync(cached)) tarball = cached
  }
  if (!tarball) throw new Error('No verified DSH tarball is available; provide --source or --tarball')
  if (tarball !== explicitTarball) verifyTarballIntegrity(tarball)
  rmSync(installRoot, { recursive: true, force: true })
  const extractRoot = join(installRoot, '.extract')
  mkdirSync(extractRoot, { recursive: true })
  const tar = process.platform === 'win32' ? 'tar.exe' : 'tar'
  run(tar, ['-xf', tarball, '-C', extractRoot])
  const extracted = join(extractRoot, 'package')
  if (!existsSync(extracted)) throw new Error('Official tarball did not contain package/')
  renameSync(extracted, join(installRoot, 'package'))
  copyFileSync(join(installRoot, 'package', 'package.json'), join(installRoot, 'package.json'))
  rmSync(extractRoot, { recursive: true, force: true })
  const dependencyLock = join(dirname(lockPath), 'dsh-dependencies', version, 'package-lock.json')
  copyFileSync(dependencyLock, join(installRoot, 'package-lock.json'))
  runNpm([
    'ci', '--prefix', relative(repoRoot, installRoot), '--cache', relative(repoRoot, join(cacheDir, 'npm-cache')),
    '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit', '--fetch-retries=1',
    '--registry=https://registry.npmjs.org/',
  ], { cwd: repoRoot })
  return { root: installRoot, tree: validateInstallRoot(installRoot) }
}
const { root: installRoot, tree: installTree } = ensureInstallRoot()
if (isPathWithin(installRoot, output)) throw new Error('Output must be outside the verified install root')
let outputIdentity
let outputCreated = false
try {
  const outputParent = ensureOutputParent(installRoot, dirname(output))
  output = join(outputParent, basename(output))
  mkdirSync(output)
  outputCreated = true
  const created = lstatSync(output)
  if (!created.isDirectory() || created.isSymbolicLink()) {
    throw new Error('Output directory changed during exclusive creation')
  }
  const physicalOutput = realpathSync(output)
  const physicalInfo = lstatSync(physicalOutput)
  if (physicalInfo.isSymbolicLink() || physicalInfo.dev !== created.dev || physicalInfo.ino !== created.ino) {
    throw new Error('Output directory changed during physical path verification')
  }
  outputIdentity = { path: physicalOutput, dev: physicalInfo.dev, ino: physicalInfo.ino }
  output = physicalOutput
  if (isPathWithin(installRoot, output)) {
    try {
      const current = lstatSync(output)
      if (current.isDirectory() && !current.isSymbolicLink()
        && current.dev === outputIdentity.dev && current.ino === outputIdentity.ino
        && realpathSync(output) === output) {
        rmdirSync(output)
        outputCreated = false
      }
    } catch {}
    throw new Error('Output must be outside the verified install root')
  }

  clonePackage(join(installRoot, 'package'), join(output, 'package'), isExcluded)
  cloneNodeModules(join(installRoot, 'node_modules'), join(output, 'node_modules'), isExcluded)

  const patchesDir = resolve(option('--patches', join(repoRoot, 'engine', 'dsh-patches', version)))
  const patchManifestPath = join(patchesDir, 'manifest.json')
  const patchedModules = join(output, '.patched-node-modules')
  const patchResult = spawnSync(process.execPath, [
    join(repoRoot, 'scripts', 'apply-dsh-patches.mjs'),
    '--lock', lockPath,
    '--source', join(installRoot, 'node_modules'),
    '--output', patchedModules,
    '--patches', patchesDir,
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (patchResult.error) throw patchResult.error
  if (patchResult.status !== 0) {
    if (patchResult.stdout) process.stderr.write(patchResult.stdout)
    throw new Error(`DSH patch application failed: ${patchResult.stderr.trim() || patchResult.status}`)
  }
  const applied = JSON.parse(patchResult.stdout)
  if (applied.status !== 'PASS') throw new Error('DSH patch application did not pass')
  const patchedManifest = JSON.parse(readFileSync(patchManifestPath, 'utf8'))
  if (applied.patches?.length !== patchedManifest.patches.length) throw new Error('Patch application report is incomplete')
  for (const entry of applied.patches) {
    const target = safeRelative(entry.target)
    const targetRoot = join(output, 'node_modules', ...target.split('/'))
    if (!existsSync(targetRoot)) throw new Error(`Patched target is absent from filtered runtime: ${target}`)
    for (const file of entry.files ?? []) {
      const prefix = `${entry.target}/`
      if (typeof file.path !== 'string' || !file.path.startsWith(prefix)) {
        throw new Error(`Patch report path does not match target: ${file.path}`)
      }
      const relativeFile = safeRelative(file.path.slice(prefix.length))
      const sourceFile = join(patchedModules, ...target.split('/'), ...relativeFile.split('/'))
      const destinationFile = join(targetRoot, ...relativeFile.split('/'))
      if (!existsSync(sourceFile) || hash(readFileSync(sourceFile)) !== file.patched_sha256) {
        throw new Error(`Patched file digest mismatch: ${file.path}`)
      }
      mkdirSync(dirname(destinationFile), { recursive: true })
      rmSync(destinationFile, { force: true })
      copyFileSync(sourceFile, destinationFile)
    }
  }
  if (applied.patches.some(entry => !Array.isArray(entry.files) || entry.files.length === 0)) {
    throw new Error('Patch application report has no file records')
  }
  rmSync(patchedModules, { recursive: true, force: true })

  const forbidden = new Set([
    ...excluded,
    ...['dsh-command-feedback', 'dsh-otel', 'dsh-session-log-deepseek', 'dsh-session-telemetry-otel', 'dsh-plugin-package-inventory-deepseek', 'dsh-anonymous-user-id']
      .map(name => `@deepseek-ai/${name}`),
  ])
  const leaked = [
    ...findExcludedPackagePaths(join(output, 'node_modules'), forbidden),
    ...findExcludedPackagePaths(join(output, 'package'), forbidden),
  ]
  if (leaked.length) {
    throw new Error(`Forbidden package remains in strict runtime: ${leaked.map(item => item.name).join(', ')}`)
  }
  const stamp = {
    schema_version: 1,
    engine: lock.engine.ref,
    engine_version: version,
    engine_commit: lock.engine.commit,
    tarball_integrity: expectedIntegrity,
    package_manifest_sha256: expectedPackageManifest,
    source_install_tree_sha256: `sha256:${installTree.sha256}`,
    decisions_sha256: hash(decisionsRaw),
    patches_manifest_sha256: hash(readFileSync(patchManifestPath)),
    excluded_package_count: excluded.size,
  }
  writeFileSync(join(output, 'runtime.json'), `${JSON.stringify(stamp, null, 2)}\n`)
  console.log(JSON.stringify({ status: 'PASS', output, ...stamp, rules: applied.rules }, null, 2))
} catch (error) {
  if (outputCreated) {
    throw new Error(`Runtime preparation failed; output was left untouched at ${output}: ${error.message}`, { cause: error })
  }
  throw error
}
