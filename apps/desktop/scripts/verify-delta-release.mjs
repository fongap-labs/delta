/** Verify the centrally extracted portable directory on the Windows release runner before upload. */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  target: { type: 'string' }, version: { type: 'string' }, 'output-dir': { type: 'string' },
} })
if (process.platform !== 'win32' || process.arch !== 'x64' || values.target !== 'x86_64-pc-windows-msvc'
  || !values.version || !values['output-dir']) throw new Error('Invalid Delta release acceptance request')
const extractedDirectory = process.env.RELEASE_EXTRACTED_DIR
const { AW_PACKAGE_ARCHIVE: archiveName, AW_PACKAGE_LAUNCHER: launcherName,
  AW_PACKAGE_EXECUTABLE: executableName, AW_PACKAGE_CLI: cliName } = process.env
if (!archiveName || !launcherName || !executableName || !cliName) throw new Error('Missing central packaging names')
if (!extractedDirectory) throw new Error('Central release acceptance must provide RELEASE_EXTRACTED_DIR')
const archive = resolve(values['output-dir'], archiveName)
const archiveStat = lstatSync(archive)
if (!archiveStat.isFile() || archiveStat.isSymbolicLink() || archiveStat.size === 0) {
  throw new Error('Central release archive is missing')
}
if (!/^[A-Za-z0-9_-]+\.cmd$/i.test(cliName)) throw new Error('Invalid portable CLI name')
const directory = resolve(extractedDirectory)
const directoryStat = lstatSync(directory)
if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
  throw new Error('Central extracted release directory is invalid')
}
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout: 300000, windowsHide: true, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(command + ' failed: ' + String(result.status))
}
function files(root, path = root) {
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const full = join(path, entry.name)
    if (entry.isSymbolicLink()) throw new Error('Unexpected symbolic link in portable archive')
    return entry.isDirectory() ? files(root, full) : [relative(root, full).split(sep).join('/')]
  })
}
if (readdirSync(directory).sort().join(',') !== ['App', 'Data', launcherName, 'Other'].sort().join(',')) {
  throw new Error('Invalid portable directory layout')
}
for (const path of [launcherName, `App/${executableName}`, `App/${cliName}`, 'App/resources/app.asar',
  'Other/VERSION.json', 'Other/LICENSE', 'Other/THIRD_PARTY_NOTICES.md']) {
  const stat = lstatSync(join(directory, path))
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw new Error('Missing release file: ' + path)
}
if (readdirSync(join(directory, 'Data')).length !== 0) throw new Error('Portable release contains user data')
const metadata = JSON.parse(readFileSync(join(directory, 'Other/VERSION.json'), 'utf8'))
if (existsSync(join(directory, 'App/resources/default_app.asar'))
  || existsSync(join(directory, 'App/debug.log'))
  || existsSync(join(directory, 'Other/DEEPSEEK-HARNESS-MIT.txt'))
  || Object.hasOwn(metadata, 'harnessSource')
  || readdirSync(join(directory, 'App/locales')).sort().join(',') !== 'en-US.pak,zh-CN.pak') {
  throw new Error('Unexpected legacy portable resources, build logs, or metadata')
}
if (!readFileSync(join(directory, 'Other/THIRD_PARTY_NOTICES.md'), 'utf8').includes('Copyright (c) 2026 DeepSeek')) {
  throw new Error('Missing upstream copyright notice')
}
if (metadata.product !== 'Delta' || metadata.version !== values.version || metadata.platform !== 'win32-x64'
  || !/^[a-f0-9]{40}$/.test(metadata.sourceCommit) || typeof metadata.sourceDirty !== 'boolean') {
  throw new Error('Portable metadata does not match the release request')
}
// Verify checksums before launching any archived executable; Electron may
// write debug.log beside its binary when crashpad diagnostics are unavailable.
const expected = new Set(files(directory).filter(path => path === launcherName || path.startsWith('App/')
  || (path.startsWith('Other/') && path !== 'Other/SHA256SUMS.txt')))
for (const line of readFileSync(join(directory, 'Other/SHA256SUMS.txt'), 'utf8').trimEnd().split(/\r?\n/)) {
  const match = /^([a-f0-9]{64})  (.+)$/.exec(line)
  if (!match) throw new Error('Invalid SHA256SUMS entry')
  const path = match[2].replaceAll('\\', '/')
  if (!expected.delete(path)) throw new Error('Unexpected or duplicate checksum entry: ' + path)
  const actual = createHash('sha256').update(readFileSync(join(directory, path))).digest('hex')
  if (actual !== match[1]) throw new Error('Checksum mismatch: ' + path)
}
if (expected.size) throw new Error('Missing checksum entries')

// Startup writes profiles and logs. Central CI rechecks the pristine tree after acceptance.
const smokeRoot = mkdtempSync(join(tmpdir(), 'Delta smoke '))
try {
  cpSync(directory, smokeRoot, { recursive: true })
  for (const name of ['UserData', 'Session', 'Logs', 'Temp', 'Home']) mkdirSync(join(smokeRoot, 'Data', name))
  const cliVersion = spawnSync('cmd.exe', ['/d', '/c', cliName, '--version'], {
    cwd: join(smokeRoot, 'App'), encoding: 'utf8', timeout: 120000, windowsHide: true,
  })
  if (cliVersion.error) throw cliVersion.error
  if (cliVersion.status !== 0 || cliVersion.stdout.trim() !== metadata.version) {
    throw new Error('Portable CLI version does not match Other/VERSION.json')
  }
  const cliHelp = spawnSync('cmd.exe', ['/d', '/c', cliName, '--help'], {
    cwd: join(smokeRoot, 'App'), stdio: 'inherit', timeout: 120000, windowsHide: true,
  })
  if (cliHelp.error) throw cliHelp.error
  if (cliHelp.status !== 0) throw new Error('Portable CLI help failed: ' + String(cliHelp.status))
  const userData = join(smokeRoot, 'Data', 'UserData')
  const home = join(smokeRoot, 'Data', 'Home')
  const temporary = join(smokeRoot, 'Data', 'Temp')
  const desktopEnvironment = {
    ...process.env,
    DELTA_PORTABLE: '1',
    DELTA_PORTABLE_ROOT: smokeRoot,
    DELTA_HOME: home,
    DSH_HOME: home,
    DSH_DESKTOP_USER_DATA_DIR: userData,
    APPDATA: userData,
    LOCALAPPDATA: userData,
    TEMP: temporary,
    TMP: temporary,
  }
  delete desktopEnvironment.ELECTRON_RUN_AS_NODE
  delete desktopEnvironment.NODE_OPTIONS
  run(join(smokeRoot, launcherName), ['--delta-portable-smoke'], {
    cwd: smokeRoot, env: desktopEnvironment, timeout: 180000,
  })
  const startup = JSON.parse(readFileSync(join(smokeRoot, 'Data', 'Temp', 'delta-startup-verified.json'), 'utf8'))
  if (startup.version !== values.version || startup.workspaceReady !== true || startup.backendReady !== true || startup.rendererReady !== true) {
    throw new Error('Portable desktop startup did not verify the requested version and workspace')
  }
  console.log('Delta portable release archive, version, checksums, CLI and desktop renderer and workspace startup verified.')
} finally {
  rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 5 })
}
