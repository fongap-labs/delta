/** Opens the native Delta menu from the Windows sidebar control. */
import { ipcRenderer } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

export function installWindowsMenu(): { dispose(): void } {
  const triggerFor = (event: Event): HTMLButtonElement | undefined => event.composedPath().find((target): target is HTMLButtonElement =>
    target instanceof HTMLButtonElement && target.matches('[data-sidebar-toggle]'))

  const preventFocus = (event: MouseEvent): void => {
    if (triggerFor(event) !== undefined) event.preventDefault()
  }

  const open = async (button: HTMLButtonElement): Promise<void> => {
    if (button.getAttribute('aria-expanded') === 'true') return
    const rect = button.getBoundingClientRect()
    button.setAttribute('aria-expanded', 'true')
    try { await ipcRenderer.invoke(DESKTOP_IPC.windowsMenu, 'application', rect.left, rect.bottom) }
    catch (error) { console.error('Delta application menu failed', error) }
    finally { button.setAttribute('aria-expanded', 'false') }
  }

  const openOnClick = (event: MouseEvent): void => {
    const button = triggerFor(event)
    if (button === undefined) return
    event.preventDefault()
    event.stopImmediatePropagation()
    void open(button)
  }

  const openOnArrowDown = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown') return
    const button = triggerFor(event)
    if (button === undefined) return
    event.preventDefault()
    event.stopImmediatePropagation()
    void open(button)
  }

  document.addEventListener('mousedown', preventFocus, true)
  document.addEventListener('click', openOnClick, true)
  document.addEventListener('keydown', openOnArrowDown, true)
  return {
    dispose: () => {
      document.removeEventListener('mousedown', preventFocus, true)
      document.removeEventListener('click', openOnClick, true)
      document.removeEventListener('keydown', openOnArrowDown, true)
    },
  }
}
