/**
 * Verify an assembled Delta Windows x64 portable release and its extracted product root.
 * Central CI sets RELEASE_EXTRACTED_DIR after extracting the release ZIP; local runs may use
 * <output-dir>/extracted/Delta when the environment variable is absent.
 *
 * Usage: node apps/desktop/scripts/verify-delta-release.mjs --target x86_64-pc-windows-msvc
 *          --version <version> --output-dir <release-output-dir>
 */
import { readRuntimeInputs } from '../../../scripts/runtime-inputs.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkChecksums, desktopAppFiles, readNodeLicense } from './release-contract.mjs'

function fail(code) {
  throw new Error(code)
}
const args = process.argv.slice(2)
function option(name) {
  const index = args.indexOf(name)
  if (index < 0 || !args[index + 1] || args[index + 1].startsWith('--')) fail(`DELTA_VERIFY_ARGUMENT_${name.replace(/[^A-Z0-9]/gi, '_').toUpperCase()}`)
  return args[index + 1]
}
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const values = {
  target: option('--target'),
  version: option('--version'),
  outputDir: resolve(option('--output-dir')),
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function checkArchive() {
  const archive = join(values.outputDir, process.env.AW_PACKAGE_ARCHIVE || 'Delta-win-x64.zip')
  if (!existsSync(archive) || !statSync(archive).isFile()) fail('DELTA_VERIFY_ARCHIVE_MISSING')
  const size = statSync(archive).size
  if (size <= 0) fail('DELTA_VERIFY_ARCHIVE_EMPTY')
  return { path: archive, bytes: size, sha256: hash(readFileSync(archive)) }
}

function resolveExtractedDir() {
  const configured = process.env.RELEASE_EXTRACTED_DIR
  const candidate = configured ? resolve(configured) : join(values.outputDir, 'extracted', 'Delta')
  if (!existsSync(candidate) || !statSync(candidate).isDirectory()) fail('DELTA_VERIFY_EXTRACTED_DIR_MISSING')
  return candidate
}

function requireFile(root, relativePath) {
  const path = join(root, ...relativePath.split('/'))
  if (!existsSync(path) || !statSync(path).isFile()) fail(`DELTA_VERIFY_REQUIRED_FILE_MISSING:${relativePath}`)
  return path
}
function requireDirectory(root, relativePath) {
  const path = join(root, ...relativePath.split('/'))
  if (!existsSync(path) || !statSync(path).isDirectory()) fail(`DELTA_VERIFY_REQUIRED_DIR_MISSING:${relativePath}`)
  return path
}

function readAsarEntries(archivePath) {
  const bytes = readFileSync(archivePath)
  if (bytes.length < 16 || bytes.readUInt32LE(0) !== 4) fail('DELTA_VERIFY_ASAR_HEADER')
  const headerSize = bytes.readUInt32LE(4)
  const jsonLength = bytes.readUInt32LE(12)
  if (headerSize < 8 || jsonLength < 2 || 16 + jsonLength > bytes.length) fail('DELTA_VERIFY_ASAR_HEADER')
  let header
  try { header = JSON.parse(bytes.toString('utf8', 16, 16 + jsonLength)) } catch { fail('DELTA_VERIFY_ASAR_JSON') }
  const base = 8 + headerSize
  const entries = new Map()
  function visit(node, prefix) {
    if (!node || typeof node !== 'object' || typeof node.files !== 'object') return
    for (const [name, child] of Object.entries(node.files)) {
      if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) fail('DELTA_VERIFY_ASAR_NAME')
      const path = prefix ? `${prefix}/${name}` : name
      if (entries.has(path)) fail('DELTA_VERIFY_ASAR_DUPLICATE')
      if (child && typeof child.files === 'object') { visit(child, path); continue }
      if (!child || !Number.isSafeInteger(child.size) || !/^\d+$/.test(String(child.offset))) continue
      const offset = base + Number(child.offset)
      if (child.size < 0 || offset < base || offset + child.size > bytes.length) fail('DELTA_VERIFY_ASAR_BOUNDS')
      entries.set(path, { size: child.size, offset })
    }
  }
  visit(header, '')
  return { bytes, entries }
}

function checkAppArchive(root) {
  const { bytes, entries } = readAsarEntries(requireFile(root, 'App/resources/app.asar'))
  const files = [
    ...desktopAppFiles,
    'package.json',
  ]
  for (const file of files) {
    if (!entries.has(file) || entries.get(file).size === 0) fail(`DELTA_VERIFY_ASAR_FILE_MISSING:${file}`)
  }
  const { offset, size } = entries.get('package.json')
  const manifest = JSON.parse(bytes.toString('utf8', offset, offset + size))
  if (manifest.version !== values.version) fail('DELTA_VERIFY_ASAR_VERSION_MISMATCH')
  for (const name of entries.keys()) {
    if (/^(?:lib|ui-dist|src|product-host\.mjs)(?:\/|$)/.test(name)) fail(`DELTA_VERIFY_SECOND_UI:${name}`)
  }
}

function checkLayout(root) {
  requireDirectory(root, 'App')
  requireDirectory(root, 'Data')
  requireDirectory(root, 'Other')
  requireFile(root, 'App/resources/ui/ui-manifest.json')
  requireFile(root, 'App/resources/ui/host/delta-ui-host/src/index.mjs')
  requireFile(root, 'App/resources/dsh/product/delta-adapter-dsh/src/headless-main.mjs')
  const files = [
    'Delta.exe',
    'App/delta.exe',
    'App/delta.cmd',
    'App/runtime/node.exe',
      'App/runtime/LICENSE',
      'App/LICENSE',
      'App/LICENSES.chromium.html',
    'App/resources/app.asar',
    'App/resources/dsh/lib/bin.js',
    'App/resources/dsh/package.json',
    'App/resources/dsh/runtime.json',
    'Other/README.md',
    'Other/VERSION.json',
    'Other/LICENSE',
    'Other/THIRD_PARTY_NOTICES.md',
    'Other/UPGRADE.md',
    'Other/SHA256SUMS.txt',
  ]
  return files.map(file => requireFile(root, file))
}

function checkMetadata(root) {
  const metadata = JSON.parse(readFileSync(join(root, 'Other', 'VERSION.json'), 'utf8'))
  if (metadata.product !== 'Delta') fail('DELTA_VERIFY_VERSION_PRODUCT')
  if (metadata.version !== values.version) fail('DELTA_VERIFY_VERSION_MISMATCH')
  if (metadata.platform !== 'win32-x64') fail('DELTA_VERIFY_PLATFORM_MISMATCH')
  if (typeof metadata.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(metadata.sourceCommit)) fail('DELTA_VERIFY_SOURCE_COMMIT')
  if (typeof metadata.sourceDirty !== 'boolean') fail('DELTA_VERIFY_SOURCE_DIRTY')
  if (Object.hasOwn(metadata, 'harnessSource')) fail('DELTA_VERIFY_LEGACY_VERSION_FIELD')
  const appManifest = JSON.parse(readFileSync(join(root, 'App', 'resources', 'app', 'package.json'), 'utf8'))
  if (appManifest.version !== values.version) fail('DELTA_VERIFY_APP_VERSION_MISMATCH')
  const ui = JSON.parse(readFileSync(join(root, 'App/resources/ui/ui-manifest.json'), 'utf8'))
  const uiLock = readFileSync(join(repoRoot, 'apps/web/ui.lock.json'))
  if (ui.protocol !== 'delta-web-v1' || metadata.ui?.protocol !== ui.protocol
    || metadata.ui?.revision !== ui.revision || metadata.ui?.lock_sha256 !== ui.lock_sha256
    || ui.lock_sha256 !== createHash('sha256').update(uiLock).digest('hex')) fail('DELTA_VERIFY_UI_IDENTITY')
  return metadata
}

function readDecisions() {
  const decisionsRaw = readFileSync(join(repoRoot, 'engine', 'upstream-decisions.json'))
  const decisions = JSON.parse(decisionsRaw.toString('utf8')).decisions
  const excluded = Object.entries(decisions)
    .filter(([, item]) => item && ['DEFER', 'REJECT', 'REMOVE'].includes(item.decision))
    .map(([name]) => name)
  return { decisionsRaw, excluded }
}

function checkForbiddenPackages(root, excluded) {
  const excludedSet = new Set(excluded)
  const dshModules = join(root, 'App', 'resources', 'dsh', 'node_modules')
  let inspected = 0
  function visitNodeModules(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('@')) {
        for (const nested of readdirSync(join(directory, entry.name), { withFileTypes: true })) {
          if (!nested.isDirectory()) continue
          if (nested.name === 'node_modules') {
            visitNodeModules(join(directory, entry.name, nested.name))
            continue
          }
          const name = `${entry.name}/${nested.name}`
          if (excludedSet.has(name)) fail(`DELTA_VERIFY_FORBIDDEN_PACKAGE:${name}`)
          inspected++
          const nestedModules = join(directory, entry.name, nested.name, 'node_modules')
          if (existsSync(nestedModules)) visitNodeModules(nestedModules)
        }
      } else {
        if (excludedSet.has(entry.name)) fail(`DELTA_VERIFY_FORBIDDEN_PACKAGE:${entry.name}`)
        inspected++
        const nestedModules = join(directory, entry.name, 'node_modules')
        if (existsSync(nestedModules)) visitNodeModules(nestedModules)
      }
    }
  }
  visitNodeModules(dshModules)
  return inspected
}

function checkRuntimeStamp(root, excluded) {
  const lock = readRuntimeInputs(join(repoRoot, 'engine', 'lock.json'))
  const decisionsRaw = readFileSync(join(repoRoot, 'engine', 'upstream-decisions.json'))
  const patchManifestPath = join(repoRoot, 'engine', 'dsh-patches', lock.engine.version, 'manifest.json')
  const runtime = JSON.parse(readFileSync(join(root, 'App', 'resources', 'dsh', 'runtime.json'), 'utf8'))
  if (runtime.engine !== lock.engine.ref || runtime.engine_version !== lock.engine.version
    || runtime.engine_commit !== lock.engine.commit || runtime.tarball_integrity !== lock.source.tarball_integrity
    || runtime.package_manifest_sha256 !== lock.source.package_manifest_sha256
    || runtime.source_install_tree_sha256 !== lock.source.install_tree_sha256
    || runtime.decisions_sha256 !== hash(decisionsRaw)
    || runtime.patches_manifest_sha256 !== hash(readFileSync(patchManifestPath))
    || runtime.excluded_package_count !== excluded.length) {
    fail('DELTA_VERIFY_RUNTIME_STAMP_MISMATCH')
  }
  const dshManifest = JSON.parse(readFileSync(join(root, 'App', 'resources', 'dsh', 'package.json'), 'utf8'))
  if (dshManifest.version !== lock.engine.version) fail('DELTA_VERIFY_DSH_VERSION_MISMATCH')
  return runtime
}

function isolatedEnv(root) {
  const workRoot = join(repoRoot, '.work')
  mkdirSync(workRoot, { recursive: true })
  const base = mkdtempSync(join(workRoot, 'release-verify-'))
  for (const name of ['home', 'appdata', 'localdata', 'temp', 'cache']) {
    mkdirSync(join(base, name), { recursive: true })
  }
  const env = { ...process.env }
  env.USERPROFILE = join(base, 'home')
  env.HOME = env.USERPROFILE
  env.APPDATA = join(base, 'appdata')
  env.LOCALAPPDATA = join(base, 'localdata')
  env.TEMP = join(base, 'temp')
  env.TMP = env.TEMP
  env.XDG_CONFIG_HOME = join(base, 'home', '.config')
  env.XDG_CACHE_HOME = join(base, 'cache')
  env.NODE_COMPILE_CACHE = join(base, 'node-compile-cache')
  env.DELTA_PORTABLE_ROOT = root
  env.DELTA_HOME = join(base, 'home', '.delta')
  env.DSH_HOME = join(base, 'home', '.dsh')
  delete env.DSH_TELEMETRY_DISABLED
  delete env.DSH_TELEMETRY_MODE
  for (const name of Object.keys(env)) {
    if (/^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_/i.test(name) || /API_KEY|ACCESS_TOKEN|AUTH_TOKEN/i.test(name)) delete env[name]
  }
  return { base, env }
}

function runChecked(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    ...options,
  })
  if (result.error) fail(`DELTA_VERIFY_COMMAND_ERROR:${command}`)
  return result
}

// With no arguments the native launcher starts Electron instead of the CLI.
// A dialog or an early successful exit cannot satisfy the per-run readiness check.
async function checkDesktopStartup(launcher, root, env) {
  const probe = randomUUID()
  const marker = join(root, 'Data', 'Temp', 'Electron', probe)
  const child = spawn(launcher, [], {
    cwd: root, env: { ...env, DELTA_STARTUP_PROBE: probe }, stdio: 'ignore', windowsHide: true,
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    if (child.pid) spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 })
    child.kill()
  }, 90000)
  try {
    const status = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', resolve)
    })
    if (timedOut) fail('DELTA_VERIFY_DESKTOP_TIMEOUT')
    if (status !== 0 || !existsSync(marker) || readFileSync(marker, 'utf8') !== 'ready') {
      fail('DELTA_VERIFY_DESKTOP_STARTUP')
    }
  } finally {
    clearTimeout(timer)
    rmSync(marker, { force: true })
  }
}

async function checkRuntimeBehavior(root, excluded, runtime) {
  const { base, env } = isolatedEnv(root)
  try {
    const nodeExe = join(root, 'App', 'runtime', 'node.exe')
    const dshBin = join(root, 'App', 'resources', 'dsh', 'lib', 'bin.js')
    const versionCheck = runChecked(nodeExe, ['--version'], { env })
    if (versionCheck.status !== 0) fail('DELTA_VERIFY_NODE_RUNTIME_VERSION')
    const expectedNode = readFileSync(join(repoRoot, '.node-version'), 'utf8').trim()
    readNodeLicense(join(root, 'App', 'runtime', 'LICENSE'), expectedNode)
    if (versionCheck.stdout.trim().replace(/^v/, '') !== expectedNode) fail('DELTA_VERIFY_NODE_RUNTIME_MISMATCH')

    const dshVersion = runChecked(nodeExe, [dshBin, '--version'], { env, cwd: join(root, 'App', 'resources', 'dsh') })
    if (dshVersion.status !== 0 || !dshVersion.stdout.includes(runtime.engine_version)) fail('DELTA_VERIFY_DSH_VERSION_RUN')

    for (const profile of ['headless', 'acp']) {
      const dump = runChecked(nodeExe, [dshBin, '--profile', profile, '--dump-config'], {
        env,
        cwd: join(root, 'App', 'resources', 'dsh'),
      })
      if (dump.status !== 0) fail(`DELTA_VERIFY_DUMP_CONFIG_FAILED:${profile}`)
      const output = dump.stdout
      if (!output.includes('name:')) fail(`DELTA_VERIFY_DUMP_CONFIG_EMPTY:${profile}`)
      for (const name of excluded) {
        if (output.includes(`@deepseek-ai/${name}`) || output.includes(`'${name}'`) || output.includes(`id: ${name}`)) {
          fail(`DELTA_VERIFY_FORBIDDEN_CONFIG_ENTRY:${profile}:${name}`)
        }
      }
    }

    const runtimeModule = await import(pathToFileURL(join(root, 'App/resources/dsh/product/delta-runtime/src/index.mjs')).href)
    if (typeof runtimeModule.AcpRuntimeClient !== 'function') fail('DELTA_VERIFY_RUNTIME_CLIENT_EXPORT')

    const launcher = join(root, 'Delta.exe')
    const launcherSmoke = runChecked(launcher, ['--version'], { env, cwd: root })
    if (launcherSmoke.status !== 0 || launcherSmoke.stdout.trim() !== `Delta ${values.version}`) fail('DELTA_VERIFY_LAUNCHER_VERSION')
    const launcherRuntime = runChecked(launcher, ['--runtime-version'], { env, cwd: root })
    if (launcherRuntime.status !== 0 || !launcherRuntime.stdout.includes(runtime.engine_version)) fail('DELTA_VERIFY_LAUNCHER_RUNTIME')

    const appExecutable = join(root, 'App', 'delta.exe')
    const appSmoke = runChecked(appExecutable, ['--version'], { env, cwd: join(root, 'App') })
    if (appSmoke.status !== 0 || appSmoke.stdout.trim() !== `Delta ${values.version}`) fail('DELTA_VERIFY_APP_EXECUTABLE_VERSION')

    const cmdScript = join(root, 'App', 'delta.cmd')
    const cmdSmoke = runChecked(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${cmdScript}" --version"`], {
      env,
      cwd: join(root, 'App'),
      windowsVerbatimArguments: true,
    })
    if (cmdSmoke.status !== 0 || cmdSmoke.stdout.trim() !== `Delta ${values.version}`) fail('DELTA_VERIFY_CLI_SCRIPT_VERSION')
    await checkDesktopStartup(launcher, root, env)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

async function main() {
  if (values.target !== 'x86_64-pc-windows-msvc') fail('DELTA_VERIFY_UNSUPPORTED_TARGET')
  if (process.platform !== 'win32' || process.arch !== 'x64') fail('DELTA_VERIFY_WINDOWS_X64_REQUIRED')
  const archive = checkArchive()
  const extracted = resolveExtractedDir()
  checkLayout(extracted)
  checkAppArchive(extracted)
  const metadata = checkMetadata(extracted)
  const checksumCount = await checkChecksums(extracted)
  const { excluded } = readDecisions()
  const packageCount = checkForbiddenPackages(extracted, excluded)
  const runtime = checkRuntimeStamp(extracted, excluded)
  await checkRuntimeBehavior(extracted, excluded, runtime)
  console.log(JSON.stringify({
    status: 'PASS',
    target: values.target,
    version: values.version,
    desktop_startup: 'PASS',
    archive_sha256: archive.sha256,
    archive_bytes: archive.bytes,
    checksum_entries: checksumCount,
    inspected_packages: packageCount,
    engine: runtime.engine,
    source_commit: metadata.sourceCommit,
    source_dirty: metadata.sourceDirty,
  }, null, 2))
}

main().catch(error => {
  if (process.env.DELTA_VERIFY_DEBUG === '1') console.error(error)
  const code = error instanceof Error && /^DELTA_[A-Z0-9_:.-]+$/.test(error.message)
    ? error.message
    : 'DELTA_VERIFY_FAILED'
  console.error(code)
  process.exit(1)
})
