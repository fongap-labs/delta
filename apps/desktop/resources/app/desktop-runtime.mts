import { spawn } from 'node:child_process'
import type { ChildProcess, ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export interface DesktopPaths {
  appRoot: string
  portable: boolean
  productRoot: string
  dataRoot: string
  dshEntrypoint: string
  electronAppPath: string
  electronExecutable: string
  nodeExecutable: string
}
export interface DesktopRuntimeConfiguration {
  webStartupTimeoutMs?: number
  maxWebStartupOutputBytes?: number
  checkTimeoutMs?: number
  maxVersionOutputBytes?: number
}
export interface DesktopEndpoint {
  url: string
  origin: string
  stop(): Promise<void>
  closed: Promise<number | null>
}
type WebLauncher = (paths: DesktopPaths, configuration: DesktopRuntimeConfiguration | undefined, environment: NodeJS.ProcessEnv, signal?: AbortSignal) => Promise<DesktopEndpoint>
type WebChild = ChildProcessByStdio<null, Readable, null>

const DATA_DIRECTORIES = ['Home', 'UserData', 'Session', 'Logs', 'Temp', 'Runtime', 'Workspaces']
const DSH_WEB_PREFIX = 'dsh web: '

export function parseDshWebUrl(line: unknown) {
  if (typeof line !== 'string' || !line.startsWith(DSH_WEB_PREFIX)) return undefined
  try {
    const address = line.slice(DSH_WEB_PREFIX.length).trim()
    const portMatch = /^http:\/\/127\.0\.0\.1:(\d+)(?:\/|[?#]|$)/.exec(address)
    const url = new URL(address)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !portMatch
      || url.pathname !== '/' || url.username || url.password || url.hash) return undefined
    const port = Number(portMatch[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
    return { url: address, origin: url.origin }
  } catch {
    return undefined
  }
}

async function stopChild(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise<number | null>(resolveClose => child.once('close', resolveClose))
  if (process.platform === 'win32' && child.pid !== undefined) {
    let taskkill: ChildProcess | undefined
    try {
      taskkill = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch {}
    if (taskkill) {
      const taskkillResult = await new Promise<boolean>(resolveTaskkill => {
        taskkill.once('error', () => resolveTaskkill(false))
        taskkill.once('close', code => resolveTaskkill(code === 0))
      })
      if (!taskkillResult && child.exitCode === null && child.signalCode === null) child.kill()
    } else {
      child.kill()
    }
  } else {
    child.kill()
  }
  await closed
}

function writeRuntimeDefaults(paths: DesktopPaths) {
  const runtimeDirectory = join(paths.dataRoot, 'Runtime')
  const workspaceRoot = join(paths.dataRoot, 'Workspaces')
  mkdirSync(runtimeDirectory, { recursive: true })
  mkdirSync(workspaceRoot, { recursive: true })
  const overlay = join(runtimeDirectory, 'desktop-defaults.patch.yml')
  writeFileSync(overlay, [
    '# Managed by Delta desktop; regenerated each launch for portable workspace locality.',
    '- id: workspace-controller',
    '  config:',
    `    documentsDirectory: ${JSON.stringify(workspaceRoot)}`,
    '',
  ].join('\n'))
  return overlay
}

export function startDshWeb(paths: DesktopPaths, configuration: DesktopRuntimeConfiguration | undefined, environment: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<DesktopEndpoint> {
  const timeoutMs = configuration?.webStartupTimeoutMs
  const maxOutputBytes = configuration?.maxWebStartupOutputBytes
  if (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Runtime web startup timeout is not configured.')
  if (typeof maxOutputBytes !== 'number' || !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) throw new Error('Runtime web output limit is not configured.')

  return new Promise<DesktopEndpoint>((resolveWeb, rejectWeb) => {
    let child: WebChild | undefined
    let settled = false
    let outputBytes = 0
    let pendingLine = ''
    let timeout: ReturnType<typeof setTimeout> | undefined
    const cleanupListeners = () => {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
    const rejectStartup = async (error: Error) => {
      if (settled) return
      settled = true
      cleanupListeners()
      await stopChild(child)
      rejectWeb(error)
    }
    const abort = () => { void rejectStartup(new Error('Bundled runtime web startup was cancelled.')) }

    const runtimeOverlay = writeRuntimeDefaults(paths)
    try {
      child = spawn(paths.nodeExecutable, [
        paths.dshEntrypoint, '--profile', 'web', '--patch', runtimeOverlay, '--no-open',
        '--host', '127.0.0.1', '--port', '0',
      ], {
        cwd: paths.productRoot,
        env: environment,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      })
    } catch {
      void rejectStartup(new Error('The bundled runtime web server could not be started.'))
      return
    }

    if (signal?.aborted) {
      abort()
      return
    }
    signal?.addEventListener('abort', abort, { once: true })
    timeout = setTimeout(() => { void rejectStartup(new Error('The bundled runtime web startup timed out.')) }, timeoutMs)
    const activeChild = child
    activeChild.stdout.setEncoding('utf8')
    activeChild.stdout.on('data', (chunk: string) => {
      outputBytes += Buffer.byteLength(chunk, 'utf8')
      if (outputBytes > maxOutputBytes) {
        void rejectStartup(new Error('The bundled runtime returned too much web startup output.'))
        return
      }
      pendingLine += chunk
      const lines = pendingLine.split(/\r?\n/)
      pendingLine = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith(DSH_WEB_PREFIX)) continue
        const address = parseDshWebUrl(line)
        if (!address) {
          void rejectStartup(new Error('The bundled runtime returned an invalid web address.'))
          return
        }
        if (settled) return
        settled = true
        cleanupListeners()
        let stopping: Promise<void> | undefined
        resolveWeb({
          ...address,
          stop: () => stopping ??= stopChild(activeChild),
          closed: new Promise<number | null>(resolve => activeChild.once('close', resolve)),
        })
        return
      }
    })
    activeChild.once('error', () => { void rejectStartup(new Error('The bundled runtime web server could not be started.')) })
    activeChild.once('close', () => {
      if (settled) return
      void rejectStartup(new Error('The bundled runtime web server exited before becoming ready.'))
    })
  })
}

export function createDesktopSession(paths: DesktopPaths, config: DesktopRuntimeConfiguration | undefined, launch: WebLauncher = startDshWeb) {
  const controller = new AbortController()
  let startup: Promise<Readonly<DesktopEndpoint>> | undefined
  let shutdown: Promise<void> | undefined
  return Object.freeze({
    start() {
      if (controller.signal.aborted) return Promise.reject(new Error('Desktop session has stopped.'))
      return startup ??= (async () => {
        const endpoint = await launch(paths, config, createRuntimeEnvironment(paths), controller.signal)
        const parsed = parseDshWebUrl(`${DSH_WEB_PREFIX}${endpoint.url}`)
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
    dshEntrypoint: resolve((!portable && environment.DELTA_DSH_ENTRYPOINT) || join(appRoot, 'resources', 'dsh', 'lib', 'bin.js')),
    electronAppPath: portable ? appArchive : appRoot,
    electronExecutable: existsSync(packagedElectron) ? packagedElectron : developmentElectron,
    nodeExecutable: resolve((!portable && environment.DELTA_NODE_EXECUTABLE) || join(appRoot, 'runtime', nodeExecutableName(platform))),
  }
}

export function ensurePortableDataDirectories(paths: DesktopPaths) {
  for (const directory of DATA_DIRECTORIES) {
    mkdirSync(join(paths.dataRoot, directory), { recursive: true })
  }
}

export function createRuntimeEnvironment(paths: DesktopPaths, baseEnvironment: NodeJS.ProcessEnv = process.env) {
  ensurePortableDataDirectories(paths)
  const home = join(paths.dataRoot, 'Home')
  const webProductEntrypoint = paths.portable
    ? join(paths.appRoot, 'resources', 'app', 'lib', 'delta-adapter-dsh', 'src', 'web-product-runtime.mjs')
    : resolve(paths.appRoot, '..', '..', 'packages', 'delta-adapter-dsh', 'src', 'web-product-runtime.mjs')
  const env = { ...baseEnvironment }
  if (paths.portable) {
    for (const name of Object.keys(env)) {
      if (/^(DELTA_PORTABLE_ROOT|DELTA_HOME|DSH_HOME|DSH_DESKTOP_USER_DATA_DIR|TEMP|TMP|TMPDIR|DELTA_NODE_EXECUTABLE|DELTA_DSH_ENTRYPOINT|DELTA_WEB_PRODUCT_ENTRYPOINT)$/i.test(name)) delete env[name]
    }
    env.TEMP = env.TMP = env.TMPDIR = join(paths.dataRoot, 'Temp')
  }
  return {
    ...env,
    DELTA_DESKTOP_NATIVE: '1',
    DELTA_WEB_PRODUCT_ENTRYPOINT: webProductEntrypoint,
    DELTA_PORTABLE_ROOT: paths.productRoot,
    DELTA_HOME: env.DELTA_HOME || home,
    DSH_HOME: env.DSH_HOME || home,
    DSH_DESKTOP_USER_DATA_DIR: env.DSH_DESKTOP_USER_DATA_DIR || join(paths.dataRoot, 'UserData'),
    DSH_TELEMETRY_DISABLED: baseEnvironment.DSH_TELEMETRY_DISABLED || '1',
    DSH_TELEMETRY_MODE: baseEnvironment.DSH_TELEMETRY_MODE || 'DISABLED',
  }
}

export function readRuntimeVersion(paths: DesktopPaths, configuration: DesktopRuntimeConfiguration | undefined, environment: NodeJS.ProcessEnv = createRuntimeEnvironment(paths), signal?: AbortSignal): Promise<string> {
  const timeoutMs = configuration?.checkTimeoutMs
  const maxOutputBytes = configuration?.maxVersionOutputBytes
  if (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Runtime check timeout is not configured.')
  if (typeof maxOutputBytes !== 'number' || !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) throw new Error('Runtime output limit is not configured.')

  return new Promise<string>((resolveVersion, rejectVersion) => {
    let output = ''
    let settled = false
    let childFailure: Error | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    let child: WebChild | undefined
    const finish = <T,>(callback: (value: T) => void, value: T) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      callback(value)
    }

    try {
      child = spawn(paths.nodeExecutable, [paths.dshEntrypoint, '--version'], {
        cwd: paths.productRoot,
        env: environment,
        signal,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      })
    } catch {
      finish(rejectVersion, new Error('The bundled runtime could not be started.'))
      return
    }

    const activeChild = child
    timeout = setTimeout(() => {
      childFailure = new Error('The bundled runtime check timed out.')
      activeChild.kill()
    }, timeoutMs)

    activeChild.stdout.setEncoding('utf8')
    activeChild.stdout.on('data', (chunk: string) => {
      output += chunk
      if (!childFailure && Buffer.byteLength(output, 'utf8') > maxOutputBytes) {
        childFailure = new Error('The bundled runtime returned too much version output.')
        activeChild.kill()
      }
    })
    activeChild.once('error', () => {
      childFailure ??= new Error('The bundled runtime could not be started.')
      if (activeChild.pid === undefined) finish(rejectVersion, childFailure)
    })
    activeChild.once('close', code => {
      if (childFailure) {
        finish(rejectVersion, childFailure)
        return
      }
      if (code !== 0) {
        finish(rejectVersion, new Error('The bundled runtime version check failed.'))
        return
      }
      const version = output.trim()
      if (!version) {
        finish(rejectVersion, new Error('The bundled runtime returned no version.'))
        return
      }
      finish(resolveVersion, version)
    })
  })
}
