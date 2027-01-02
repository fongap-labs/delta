import { loadKernelDriver, resolveKernelPaths } from './application-runtime.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  ensurePortableDataDirectories,
  resolveDesktopPaths,
} from './desktop-runtime.mjs'

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}


const appResources = dirname(fileURLToPath(import.meta.url))
const paths = resolveDesktopPaths(appResources)
const manifestPath = [
  join(appResources, 'package.json'),
  join(paths.appRoot, 'package.json'),
].find(existsSync)
if (!manifestPath) throw new Error('Delta desktop manifest is missing.')
const manifest = objectOf(JSON.parse(readFileSync(manifestPath, 'utf8')))
const version = manifest?.version
const releaseVersion = typeof version === 'string' && version ? version : undefined
if (paths.portable && !releaseVersion) throw new Error('Delta desktop manifest has no release version.')
const banner = releaseVersion ? `Delta ${releaseVersion}` : 'Delta (development)'

function printHelp() {
  console.log(`${banner}

Usage:
  delta                        Open the Delta desktop workspace.
  delta --version              Print the Delta release version.
  delta --help                 Show this help.
  delta --runtime-version      Print the bundled DSH runtime version.
  delta --product-headless     Serve the unified product API over JSON lines (no UI).
  delta --profile <name> ...   Start a bundled runtime profile (acp or headless).
`)
}

async function runRuntime(runtimeArgs: string[]) {
  const driver = await loadKernelDriver(paths)
  const kernelPaths = resolveKernelPaths(paths)
  if (!existsSync(paths.nodeExecutable) || !existsSync(kernelPaths.dshEntrypoint)) {
    console.error('Delta bundled runtime is incomplete.')
    return 2
  }
  ensurePortableDataDirectories(paths)
  const result = spawnSync(paths.nodeExecutable, [kernelPaths.dshEntrypoint, ...runtimeArgs], {
    cwd: paths.productRoot,
    env: driver.createDshEnvironment(kernelPaths),
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.error) {
    console.error(`Delta runtime launch failed: ${result.error.message}`)
    return 2
  }
  return result.status ?? 1
}

async function runDesktop() {
  const driver = await loadKernelDriver(paths)
  const kernelPaths = resolveKernelPaths(paths)
  if (!existsSync(paths.electronExecutable) || !existsSync(paths.electronAppPath)) {
    console.error('Delta desktop runtime is incomplete.')
    return 2
  }
  ensurePortableDataDirectories(paths)
  const result = spawnSync(paths.electronExecutable, [paths.electronAppPath], {
    cwd: paths.productRoot,
    env: driver.createDshEnvironment(kernelPaths),
    stdio: 'inherit',
    windowsHide: false,
  })
  if (result.error) {
    console.error(`Delta desktop launch failed: ${result.error.message}`)
    return 2
  }
  return result.status ?? 1
}

async function runProductHeadless() {
  const modulePath = paths.portable
    ? join(paths.appRoot, 'resources/dsh/product/delta-adapter-dsh/src/headless-main.mjs')
    : join(paths.appRoot, '../../packages/delta-adapter-dsh/src/headless-main.mjs')
  const { runHeadless } = await import(pathToFileURL(modulePath).href) as typeof import('../../../../packages/delta-adapter-dsh/src/headless-main.mjs')
  return runHeadless(resolveKernelPaths(paths))
}

const args = process.argv.slice(2)
if (args.length === 0) {
  process.exitCode = await runDesktop()
} else if (args.length === 1 && args[0] === '--product-headless') {
  process.exitCode = await runProductHeadless()
} else if (args.length === 1 && args[0] === '--version') {
  console.log(banner)
  process.exitCode = 0
} else if (args.includes('--help') || args.includes('-h')) {
  printHelp()
  process.exitCode = 0
} else if (args.length === 1 && args[0] === '--runtime-version') {
  process.exitCode = await runRuntime(['--version'])
} else {
  process.exitCode = await runRuntime(args)
}
