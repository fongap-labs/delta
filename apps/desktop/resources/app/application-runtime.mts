import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DesktopPaths, DesktopRuntimeConfiguration, DesktopEndpoint } from './desktop-runtime.mjs'
import type * as DshProcess from '../../../../packages/delta-adapter-dsh/src/process.mjs'
import type { startUiHost as StartUiHost } from '../../../../packages/delta-ui-host/src/index.mjs'

export function resolveKernelPaths(paths: DesktopPaths, environment: NodeJS.ProcessEnv = process.env) {
  return {
    appRoot: paths.appRoot, portable: paths.portable, productRoot: paths.productRoot, dataRoot: paths.dataRoot, nodeExecutable: paths.nodeExecutable,
    dshEntrypoint: resolve((!paths.portable && environment.DELTA_DSH_ENTRYPOINT) || join(paths.appRoot, 'resources/dsh/lib/bin.js')),
  }
}
export async function loadKernelDriver(paths: DesktopPaths) {
  const modulePath = paths.portable
    ? join(paths.appRoot, 'resources/dsh/product/delta-adapter-dsh/src/process.mjs')
    : resolve(paths.appRoot, '../../packages/delta-adapter-dsh/src/process.mjs')
  return await import(pathToFileURL(modulePath).href) as typeof DshProcess
}
export async function startApplication(paths: DesktopPaths, configuration: DesktopRuntimeConfiguration | undefined, environment: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<DesktopEndpoint> {
  const driver = await loadKernelDriver(paths)
  const options = resolveKernelPaths(paths, environment)
  const kernel = await driver.startDshKernel(options, configuration, driver.createDshEnvironment(options, environment), signal)
  let ui: Awaited<ReturnType<typeof StartUiHost>>
  try {
    const path = paths.portable
      ? join(paths.uiAssetsRoot, 'host/delta-ui-host/src/index.mjs')
      : resolve(paths.appRoot, '../../packages/delta-ui-host/src/index.mjs')
    const module = await import(pathToFileURL(path).href) as { startUiHost: typeof StartUiHost }
    ui = await module.startUiHost({ assetsRoot: paths.uiAssetsRoot, kernel })
    if (signal?.aborted) throw new Error('Application startup was cancelled.')
  } catch (error) { await kernel.stop(); throw error }
  let stopping: Promise<void> | undefined
  const stop = () => stopping ??= (async () => { try { await ui.stop() } finally { await kernel.stop() } })()
  signal?.addEventListener('abort', () => { void stop() }, { once: true })
  void kernel.closed.then(() => ui.stop())
  return { ...ui, stop }
}
export async function readKernelVersion(paths: DesktopPaths, configuration: DesktopRuntimeConfiguration | undefined, environment: NodeJS.ProcessEnv = process.env, signal?: AbortSignal) {
  const driver = await loadKernelDriver(paths)
  return driver.readDshRuntimeVersion(resolveKernelPaths(paths, environment), configuration, driver.createDshEnvironment(resolveKernelPaths(paths, environment), environment), signal)
}
