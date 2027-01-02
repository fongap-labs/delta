// Narrow product-owned IPC contract: arbitrary channel names are never exposed to Web.
type DesktopIpcChannel = 'delta:runtime-version' | 'delta:open-data-directory' | 'delta:shortcut-read' | 'delta:shortcut-write'
interface DesktopPreloadBridge {
  contextBridge: { exposeInMainWorld(key: string, api: unknown): void }
  ipcRenderer: { invoke(channel: DesktopIpcChannel, ...args: unknown[]): Promise<unknown> }
}
const { contextBridge, ipcRenderer }: DesktopPreloadBridge = require('electron')

const checkRuntimeVersion = () => ipcRenderer.invoke('delta:runtime-version')
const readShortcutConfig = () => ipcRenderer.invoke('delta:shortcut-read')
const writeShortcutConfig = (raw: unknown) => ipcRenderer.invoke('delta:shortcut-write', raw)
contextBridge.exposeInMainWorld('deltaDesktop', Object.freeze({
  checkRuntimeVersion,
  openDataDirectory: () => ipcRenderer.invoke('delta:open-data-directory'),
  readShortcutConfig,
  writeShortcutConfig,
}))
