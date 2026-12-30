import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createRuntimeEnvironment,
  ensurePortableDataDirectories,
  resolveDesktopPaths,
} from './desktop-runtime.mjs'

type AdapterModule = Pick<typeof import('../../../../packages/delta-adapter-dsh/src/index.mjs'), 'DshAcpAdapter'>
type RuntimeModule = Pick<typeof import('../../../../packages/delta-runtime/src/headless-product.mjs'), 'startHeadlessProduct'>
function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function hasAdapter(value: unknown): value is AdapterModule {
  return typeof objectOf(value)?.DshAcpAdapter === 'function'
}
function hasRuntime(value: unknown): value is RuntimeModule {
  return typeof objectOf(value)?.startHeadlessProduct === 'function'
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

function runRuntime(runtimeArgs: string[]) {
  if (!existsSync(paths.nodeExecutable) || !existsSync(paths.dshEntrypoint)) {
    console.error('Delta bundled runtime is incomplete.')
    return 2
  }
  ensurePortableDataDirectories(paths)
  const result = spawnSync(paths.nodeExecutable, [paths.dshEntrypoint, ...runtimeArgs], {
    cwd: paths.productRoot,
    env: createRuntimeEnvironment(paths),
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.error) {
    console.error(`Delta runtime launch failed: ${result.error.message}`)
    return 2
  }
  return result.status ?? 1
}

function runDesktop() {
  if (!existsSync(paths.electronExecutable) || !existsSync(paths.electronAppPath)) {
    console.error('Delta desktop runtime is incomplete.')
    return 2
  }
  ensurePortableDataDirectories(paths)
  const result = spawnSync(paths.electronExecutable, [paths.electronAppPath], {
    cwd: paths.productRoot,
    env: createRuntimeEnvironment(paths),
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
  async function loadProduct() {
    try {
      // The portable layout is assembled by the packager, not present in the
      // source checkout. Resolve the exact paths at runtime and check exports.
      const adapter: unknown = await import(new URL('./lib/delta-adapter-dsh/src/index.mjs', import.meta.url).href)
      const runtime: unknown = await import(new URL('./lib/delta-runtime/src/headless-product.mjs', import.meta.url).href)
      if (!hasAdapter(adapter) || !hasRuntime(runtime)) throw new Error('Delta bundled product entrypoints are invalid.')
      return { adapter, runtime }
    } catch (error) {
      if (paths.portable || objectOf(error)?.code !== 'ERR_MODULE_NOT_FOUND') throw error
      return {
        adapter: await import('../../../../packages/delta-adapter-dsh/src/index.mjs'),
        runtime: await import('../../../../packages/delta-runtime/src/headless-product.mjs'),
      }
    }
  }
  if (!existsSync(paths.nodeExecutable) || !existsSync(paths.dshEntrypoint)) {
    console.error('Delta bundled runtime is incomplete.')
    return 2
  }
  ensurePortableDataDirectories(paths)
  const { adapter, runtime } = await loadProduct()
  const product = await runtime.startHeadlessProduct({
    adapter: new adapter.DshAcpAdapter({
      command: paths.nodeExecutable,
      args: [paths.dshEntrypoint, '--profile', 'acp'],
      cwd: paths.productRoot,
      env: createRuntimeEnvironment(paths),
      requestTimeoutMs: 30_000,
    }),
  })
  const shutdown = () => { void product.stop() }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  const exit = await product.closed
  const code = objectOf(exit)?.code
  if (code === undefined || code === null) return 0
  return typeof code === 'number' && Number.isInteger(code) ? code : 1
}

const args = process.argv.slice(2)
if (args.length === 0) {
  process.exitCode = runDesktop()
} else if (args.length === 1 && args[0] === '--product-headless') {
  process.exitCode = await runProductHeadless()
} else if (args.length === 1 && args[0] === '--version') {
  console.log(banner)
  process.exitCode = 0
} else if (args.includes('--help') || args.includes('-h')) {
  printHelp()
  process.exitCode = 0
} else if (args.length === 1 && args[0] === '--runtime-version') {
  process.exitCode = runRuntime(['--version'])
} else {
  process.exitCode = runRuntime(args)
}
