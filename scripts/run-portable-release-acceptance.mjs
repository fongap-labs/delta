/**
 * Local equivalent of central portable assembly + Windows acceptance.
 * Consumes the .packaging staging directory produced by build-delta-release.ps1, creates the
 * prefixed Delta layout, ZIP archive, and extraction, then runs verify-delta-release.mjs and a
 * relocation smoke. This is local evidence tooling; central CI performs its own trusted assembly.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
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
const outputDir = resolve(required('--output-dir'))
const version = required('--version')
const target = option('--target', 'x86_64-pc-windows-msvc')
const staging = join(outputDir, '.packaging')
const recipePath = join(staging, 'recipe.json')
if (!existsSync(recipePath)) throw new Error('Missing .packaging/recipe.json; run build-delta-release.ps1 first')
const recipe = JSON.parse(readFileSync(recipePath, 'utf8'))
const archiveName = 'Delta-win-x64.zip'
if (recipe.output !== archiveName || recipe.launcher !== 'Delta.exe') throw new Error('Unexpected packaging recipe')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} failed with exit ${result.status}: ${(result.stderr || result.stdout || '').trim().slice(-800)}`)
  return result
}
function linkOrCopy(source, destination) {
  try { linkSync(source, destination) } catch { copyFileSync(source, destination) }
}
function cloneDirectory(source, destination) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) cloneDirectory(from, to)
    else linkOrCopy(from, to)
  }
}
function listFiles(root, current = root) {
  const result = []
  for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(current, entry.name)
    if (entry.isDirectory()) result.push(...listFiles(root, path))
    else result.push(path)
  }
  return result
}

const localWork = join(outputDir, '.local-assembly')
if (existsSync(localWork)) rmSync(localWork, { recursive: true, force: true })
const layout = join(localWork, 'layout')
const productRoot = join(layout, 'Delta')
mkdirSync(productRoot, { recursive: true })
cloneDirectory(join(staging, recipe.app), join(productRoot, 'App'))
cloneDirectory(join(staging, recipe.other), join(productRoot, 'Other'))
copyFileSync(join(staging, recipe.launcher), join(productRoot, 'Delta.exe'))
mkdirSync(join(productRoot, 'Data'), { recursive: true })

const checksumEntries = []
const checksumSources = []
for (const file of listFiles(join(productRoot, 'App'))) {
  const entry = [`App/${relative(join(productRoot, 'App'), file).split(sep).join('/')}`]
  checksumEntries.push(entry)
  checksumSources.push({ entry, file })
}
for (const file of listFiles(join(productRoot, 'Other'))) {
  const path = `Other/${relative(join(productRoot, 'Other'), file).split(sep).join('/')}`
  if (path === 'Other/SHA256SUMS.txt') continue
  const entry = [path]
  checksumEntries.push(entry)
  checksumSources.push({ entry, file })
}
const launcherEntry = ['Delta.exe']
checksumEntries.push(launcherEntry)
checksumSources.push({ entry: launcherEntry, file: join(productRoot, 'Delta.exe') })
let checksumIndex = 0
async function checksumWorker() {
  for (;;) {
    const index = checksumIndex++
    if (index >= checksumSources.length) return
    const { entry, file } = checksumSources[index]
    entry.push(hash(await readFile(file)))
  }
}
await Promise.all(Array.from({ length: 32 }, () => checksumWorker()))
checksumEntries.sort(([left], [right]) => left.localeCompare(right))
writeFileSync(join(productRoot, 'Other', 'SHA256SUMS.txt'), `${checksumEntries.map(([path, digest]) => `${digest}  ${path}`).join('\n')}\n`)

const archivePath = join(outputDir, archiveName)
rmSync(archivePath, { force: true })
const tar = process.platform === 'win32' ? 'tar.exe' : 'tar'
run(tar, ['-a', '-c', '-f', archivePath, '-C', layout, 'Delta'])
const archiveBytes = statSync(archivePath).size
const archiveSha = hash(readFileSync(archivePath))
rmSync(layout, { recursive: true, force: true })

const extractedRoot = join(outputDir, 'extracted')
if (existsSync(extractedRoot)) rmSync(extractedRoot, { recursive: true, force: true })
mkdirSync(extractedRoot, { recursive: true })
run(tar, ['-xf', archivePath, '-C', extractedRoot])
const extractedProduct = join(extractedRoot, 'Delta')
if (!existsSync(extractedProduct)) throw new Error('Archive extraction did not create Delta/')

const verify = spawnSync(process.execPath, [
  join(repoRoot, 'apps', 'desktop', 'scripts', 'verify-delta-release.mjs'),
  '--target', target, '--version', version, '--output-dir', outputDir,
], {
  cwd: repoRoot,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, RELEASE_EXTRACTED_DIR: extractedProduct, UV_THREADPOOL_SIZE: '32' },
})
if (verify.stdout) process.stdout.write(verify.stdout)
if (verify.stderr) process.stderr.write(verify.stderr)
if (verify.status !== 0) throw new Error(`verify-delta-release.mjs failed with exit ${verify.status}`)
const verification = JSON.parse(verify.stdout)

const relocatedBase = join(outputDir, 'relocated')
if (existsSync(relocatedBase)) rmSync(relocatedBase, { recursive: true, force: true })
const relocated = join(relocatedBase, 'Delta 测试')
const appData = join(relocatedBase, 'appdata')
const localData = join(relocatedBase, 'localdata')
mkdirSync(appData, { recursive: true })
mkdirSync(localData, { recursive: true })
async function renameWithRetry(source, destination) {
  let lastError
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      renameSync(source, destination)
      return
    } catch (error) {
      lastError = error
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  throw lastError
}
await renameWithRetry(extractedProduct, relocated)
if (existsSync(extractedProduct)) throw new Error('Relocation left the original product path available')
const relocatedEnv = {
  ...process.env,
  APPDATA: appData,
  LOCALAPPDATA: localData,
  DELTA_PORTABLE_ROOT: relocated,
  DSH_HOME: join(relocated, 'Data', 'Home'),
  DSH_DESKTOP_USER_DATA_DIR: join(relocated, 'Data', 'UserData'),
}
const relocatedVersion = run(join(relocated, 'Delta.exe'), ['--version'], { cwd: relocated, env: relocatedEnv, windowsHide: true })
if (relocatedVersion.stdout.trim() !== `Delta ${version}`) throw new Error('Relocated Delta.exe version mismatch')
const relocatedRuntime = run(join(relocated, 'Delta.exe'), ['--runtime-version'], { cwd: relocated, env: relocatedEnv, windowsHide: true })
if (!relocatedRuntime.stdout.includes(verification.engine.replace(/^dsh-v/, ''))) throw new Error('Relocated runtime version mismatch')

rmSync(staging, { recursive: true, force: true })
rmSync(localWork, { recursive: true, force: true })
const summary = {
  schema_version: 1,
  status: 'PASS',
  target,
  version,
  archive: { name: archiveName, bytes: archiveBytes, sha256: archiveSha },
  verification,
  relocation: {
    original_path_removed: true,
    launcher_version: relocatedVersion.stdout.trim(),
    runtime_version_output: relocatedRuntime.stdout.trim(),
  },
}
writeFileSync(join(outputDir, 'acceptance-summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
console.log(JSON.stringify(summary, null, 2))
