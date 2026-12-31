import { app, BrowserWindow, ipcMain, shell } from 'electron'
import type { BrowserWindowConstructorOptions, IpcMainInvokeEvent } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createRuntimeEnvironment,
  ensurePortableDataDirectories,
  readRuntimeVersion,
  resolveDesktopPaths,
  createDesktopSession,
} from './desktop-runtime.mjs'
import type { DesktopEndpoint, DesktopRuntimeConfiguration } from './desktop-runtime.mjs'
import { isDeepSeekAuthorizationUrl } from './external-links.mjs'

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function readDesktopConfiguration(raw: unknown): { deltaRuntime: DesktopRuntimeConfiguration; deltaDesktopWindow: BrowserWindowConstructorOptions } {
  const manifest = objectOf(raw)
  const runtime = objectOf(manifest?.deltaRuntime)
  const window = objectOf(manifest?.deltaDesktopWindow)
  if (!runtime || !window) throw new Error('Delta desktop configuration is missing.')
  const { checkTimeoutMs, maxVersionOutputBytes, webStartupTimeoutMs, maxWebStartupOutputBytes } = runtime
  if (typeof checkTimeoutMs !== 'number' || typeof maxVersionOutputBytes !== 'number' ||
    typeof webStartupTimeoutMs !== 'number' || typeof maxWebStartupOutputBytes !== 'number') {
    throw new Error('Delta desktop runtime configuration is invalid.')
  }
  const { width, height, minWidth, minHeight } = window
  if (typeof width !== 'number' || typeof height !== 'number' ||
    typeof minWidth !== 'number' || typeof minHeight !== 'number') {
    throw new Error('Delta desktop window configuration is invalid.')
  }
  return {
    deltaRuntime: { checkTimeoutMs, maxVersionOutputBytes, webStartupTimeoutMs, maxWebStartupOutputBytes },
    deltaDesktopWindow: { ...window, width, height, minWidth, minHeight },
  }
}


const moduleDirectory = dirname(fileURLToPath(import.meta.url))
const paths = resolveDesktopPaths(moduleDirectory)
const appResources = app.getAppPath().endsWith('.asar')
  ? app.getAppPath()
  : join(app.getAppPath(), 'resources', 'app')
const brandIconPath = [
  join(dirname(appResources), 'delta.ico'),
  join(moduleDirectory, '..', '..', '..', '..', 'resources', 'brand', 'delta.ico'),
].find(existsSync)
if (!brandIconPath) throw new Error('Delta desktop icon is missing.')
const manifestPath = [
  join(appResources, 'package.json'),
  join(app.getAppPath(), 'package.json'),
].find(existsSync)
if (!manifestPath) throw new Error('Delta desktop manifest is missing.')
const manifest = readDesktopConfiguration(JSON.parse(readFileSync(manifestPath, 'utf8')))
const dataDirectories = {
  userData: join(paths.dataRoot, 'UserData', 'Electron'),
  sessionData: join(paths.dataRoot, 'Session', 'Electron'),
  logs: join(paths.dataRoot, 'Logs', 'Electron'),
  temp: join(paths.dataRoot, 'Temp', 'Electron'),
}

ensurePortableDataDirectories(paths)
for (const directory of Object.values(dataDirectories)) mkdirSync(directory, { recursive: true })
for (const name of ['userData', 'sessionData', 'logs', 'temp'] as const) app.setPath(name, dataDirectories[name])

let mainWindow: BrowserWindow | undefined
const session = createDesktopSession(paths, manifest.deltaRuntime)
let endpoint: Awaited<ReturnType<typeof session.start>> | undefined
let runtimeShutdownStarted = false

function assertTrustedSender(event: IpcMainInvokeEvent) {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame
    || !event.senderFrame || !endpoint || new URL(event.senderFrame.url).origin !== endpoint.origin) {
    throw new Error('The desktop request is not authorized.')
  }
}

ipcMain.handle('delta:runtime-version', async event => {
  assertTrustedSender(event)
  return readRuntimeVersion(paths, manifest.deltaRuntime, createRuntimeEnvironment(paths), session.signal)
})

const shortcutConfigPath = join(paths.dataRoot, 'Home', 'desktop-shortcuts.json')
const SHORTCUT_CONFIG_MAX_BYTES = 100_000

ipcMain.handle('delta:open-data-directory', async event => {
  assertTrustedSender(event)
  ensurePortableDataDirectories(paths)
  const error = await shell.openPath(paths.dataRoot)
  if (error) throw new Error('The local data directory could not be opened.')
  return undefined
})

function isTrustedShortcutSender(event: IpcMainInvokeEvent) {
  try {
    assertTrustedSender(event)
    return true
  } catch {
    return false
  }
}

ipcMain.handle('delta:shortcut-read', event => {
  if (!isTrustedShortcutSender(event)) return null
  try {
    const raw = readFileSync(shortcutConfigPath, 'utf8')
    return raw.length <= SHORTCUT_CONFIG_MAX_BYTES ? raw : null
  } catch {
    return null
  }
})

ipcMain.handle('delta:shortcut-write', (event, raw: unknown) => {
  if (!isTrustedShortcutSender(event) || typeof raw !== 'string' || raw.length > SHORTCUT_CONFIG_MAX_BYTES) return false
  const temporary = `${shortcutConfigPath}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(shortcutConfigPath), { recursive: true })
    writeFileSync(temporary, raw, 'utf8')
    renameSync(temporary, shortcutConfigPath)
    return true
  } catch {
    try { rmSync(temporary, { force: true }) } catch {}
    // Fail closed: a storage failure leaves the previous valid shortcut file untouched.
    return false
  }
})

function createWindow({ origin, url: entryUrl }: Pick<DesktopEndpoint, 'origin' | 'url'>) {
  const windowConfiguration = manifest.deltaDesktopWindow
  const preloadPath = join(appResources, 'preload.cjs')
  if (!existsSync(preloadPath)) {
    throw new Error('Delta desktop interface assets are incomplete.')
  }

  mainWindow = new BrowserWindow({
    ...windowConfiguration,
    ...(process.platform === 'win32' ? { icon: brandIconPath } : {}),
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: true } : {}),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      allowRunningInsecureContent: false,
      contextIsolation: true,
      nodeIntegration: false,
      preload: preloadPath,
      sandbox: true,
      webviewTag: false,
    },
  })

  const allowedOrigin = origin
  const contents = mainWindow.webContents
  const style = readFileSync(join(appResources, 'workspace.css'), 'utf8')
  contents.on('dom-ready', () => {
    if (new URL(contents.getURL()).origin === allowedOrigin) {
      void contents.insertCSS(style).catch(() => console.error('Desktop theme failed to load.'))
    }
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isDeepSeekAuthorizationUrl(url)) void shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  mainWindow.webContents.on('did-create-window', child => {
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (isDeepSeekAuthorizationUrl(url)) void shell.openExternal(url).catch(() => {})
      if (!child.isDestroyed()) child.destroy()
    })
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== allowedOrigin) event.preventDefault()
    } catch {
      event.preventDefault()
    }
  })
  const window = mainWindow
  const shown = new Promise<void>(resolve => {
    window.once('ready-to-show', () => {
      window.show()
      resolve()
    })
  })
  mainWindow.once('closed', () => {
    mainWindow = undefined
  })
  const probe = process.env.DELTA_STARTUP_PROBE
  void Promise.all([window.loadURL(entryUrl), shown]).then(() => {
    if (!paths.portable || !probe || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(probe)) return
    if (!window.isVisible() || contents.isCrashed() || new URL(contents.getURL()).origin !== allowedOrigin) {
      throw new Error('Desktop window is not ready.')
    }
    writeFileSync(join(dataDirectories.temp, probe), 'ready', { flag: 'wx' })
    app.quit()
  }).catch(() => {
    console.error('Delta desktop interface failed to load.')
    process.exitCode = 1
    app.quit()
  })
}

const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed() || runtimeShutdownStarted) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
})

if (primary) app.whenReady().then(async () => {
  endpoint = await session.start()
  if (session.signal.aborted) return
  void endpoint.closed.then(() => {
    if (!session.signal.aborted) app.quit()
  })
  createWindow(endpoint)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && endpoint && !session.signal.aborted) createWindow(endpoint)
  })
}).catch(() => {
  console.error('Delta desktop startup failed.')
  process.exitCode = 1
  app.quit()
})

app.on('before-quit', event => {
  if (!primary || runtimeShutdownStarted) return
  runtimeShutdownStarted = true
  event.preventDefault()
  void (async () => {
    try {
      await session.stop()
    } catch {}
    endpoint = undefined
    app.quit()
  })()
})
app.on('window-all-closed', () => app.quit())
