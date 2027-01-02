import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PORTABLE_DATA_DIRECTORIES, parseLocalProductUrl } from './host-contract.mjs'
import type { RuntimeConfiguration, ProductEndpoint } from './host-contract.mjs'
export type DesktopRuntimeConfiguration = RuntimeConfiguration
export type DesktopEndpoint = ProductEndpoint
export interface DesktopPaths {
  appRoot: string
  portable: boolean
  productRoot: string
  dataRoot: string
  uiAssetsRoot: string
  electronAppPath: string
  electronExecutable: string
  nodeExecutable: string
}
export type DesktopLauncher = (paths: DesktopPaths, configuration: RuntimeConfiguration | undefined, environment: NodeJS.ProcessEnv, signal?: AbortSignal) => Promise<ProductEndpoint>
export function createDesktopSession(paths: DesktopPaths, config: DesktopRuntimeConfiguration | undefined, launch: DesktopLauncher) {
  const controller = new AbortController()
  let startup: Promise<Readonly<DesktopEndpoint>> | undefined
  let shutdown: Promise<void> | undefined
  return Object.freeze({
    start() {
      if (controller.signal.aborted) return Promise.reject(new Error('Desktop session has stopped.'))
      return startup ??= (async () => {
        const endpoint = await launch(paths, config, process.env, controller.signal)
        const parsed = parseLocalProductUrl(endpoint.url)
        if (!parsed || parsed.origin !== endpoint.origin || controller.signal.aborted) {
          await endpoint.stop()
          throw new Error('Desktop session endpoint is unavailable.')
        }
        return Object.freeze({ ...parsed, closed: endpoint.closed, stop: endpoint.stop })
      })()
    },
    stop() {
      controller.abort()
      return shutdown ??= (async () => {
        const session = await startup?.catch(() => undefined)
        await session?.stop()
      })()
    },
    signal: controller.signal,
  })
}

function platformExecutable(platform: NodeJS.Platform) {
  if (platform === 'win32') return 'electron.exe'
  if (platform === 'darwin') return join('Electron.app', 'Contents', 'MacOS', 'Electron')
  return 'electron'
}

function nodeExecutableName(platform: NodeJS.Platform) {
  return platform === 'win32' ? 'node.exe' : 'node'
}

export function resolveDesktopPaths(applicationResources: string, environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): DesktopPaths {
  const appRoot = resolve(applicationResources, '..', '..')
  const electronName = platformExecutable(platform)
  const packagedElectron = join(appRoot, electronName)
  const developmentElectron = join(appRoot, 'node_modules', 'electron', 'dist', electronName)
  const appArchive = join(appRoot, 'resources', 'app.asar')
  const portable = existsSync(appArchive)
  const productRoot = portable ? resolve(appRoot, '..') : resolve(environment.DELTA_PORTABLE_ROOT || appRoot)

  return {
    appRoot,
    portable,
    productRoot,
    dataRoot: join(productRoot, 'Data'),
    uiAssetsRoot: resolve((!portable && environment.DELTA_UI_ROOT) || (portable ? join(appRoot, 'resources', 'ui') : join(appRoot, '..', '..', '.work', 'ui'))),
    electronAppPath: portable ? appArchive : appRoot,
    electronExecutable: existsSync(packagedElectron) ? packagedElectron : developmentElectron,
    nodeExecutable: resolve((!portable && environment.DELTA_NODE_EXECUTABLE) || join(appRoot, 'runtime', nodeExecutableName(platform))),
  }
}

export function ensurePortableDataDirectories(paths: DesktopPaths) {
  for (const directory of PORTABLE_DATA_DIRECTORIES) {
    mkdirSync(join(paths.dataRoot, directory), { recursive: true })
  }
}
