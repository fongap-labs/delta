import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = join(desktopRoot, '..', '..')
const electronRoot = join(desktopRoot, 'node_modules', 'electron')
const electronManifest = JSON.parse(readFileSync(join(electronRoot, 'package.json'), 'utf8'))
const expectedPath = process.platform === 'win32'
  ? 'electron.exe'
  : process.platform === 'darwin'
    ? join('Electron.app', 'Contents', 'MacOS', 'Electron')
    : 'electron'
const executable = join(electronRoot, 'dist', expectedPath)
const versionFile = join(electronRoot, 'dist', 'version')
const pathFile = join(electronRoot, 'path.txt')

function installed() {
  if (!existsSync(executable) || !existsSync(versionFile) || !existsSync(pathFile)) return false
  return readFileSync(versionFile, 'utf8').replace(/^v/, '').trim() === electronManifest.version
    && readFileSync(pathFile, 'utf8').trim() === expectedPath
}

if (!installed()) {
  const installer = join(electronRoot, 'install.js')
  if (!existsSync(installer)) throw new Error('The pinned Electron installer is missing.')
  const cache = join(repoRoot, '.work', 'electron-cache')
  mkdirSync(cache, { recursive: true })
  const result = spawnSync(process.execPath, [installer], {
    cwd: desktopRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      electron_config_cache: cache,
    },
    maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0 || !installed()) {
    const output = `${result.stderr || ''}${result.stdout || ''}`.trim().slice(-3000)
    throw new Error(`Pinned Electron runtime installation failed.\n${output}`)
  }
}

console.log(JSON.stringify({
  status: 'PASS',
  version: electronManifest.version,
  platform: process.platform,
  executable,
}, null, 2))
