// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installWindowsMenu } from '../src/preload-menu.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'

const invoke = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<void>>())
vi.mock('electron', () => ({ ipcRenderer: { invoke } }))
let menu: ReturnType<typeof installWindowsMenu> | undefined

beforeEach(() => {
  document.body.replaceChildren()
  invoke.mockResolvedValue(undefined)
})

afterEach(() => {
  menu?.dispose()
  menu = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function createSidebarToggle(): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset.sidebarToggle = ''
  button.setAttribute('aria-expanded', 'false')
  document.body.append(button)
  return button
}

it('opens the native application menu from the sidebar toggle without collapsing it', async () => {
  let close!: () => void
  invoke.mockImplementation(() => new Promise<void>((resolve) => { close = resolve }))
  menu = installWindowsMenu()
  const button = createSidebarToggle()
  const icon = document.createElement('span')
  button.append(icon)
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 0, 40, 40))
  let collapsed = false
  button.addEventListener('click', () => { collapsed = true })

  const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  button.dispatchEvent(mouseDown)
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  icon.dispatchEvent(click)

  expect(mouseDown.defaultPrevented).toBe(true)
  expect(click.defaultPrevented).toBe(true)
  expect(collapsed).toBe(false)
  expect(invoke).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.windowsMenu, 'application', 12, 40)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  close()
  await vi.waitFor(() => { expect(button.getAttribute('aria-expanded')).toBe('false') })
})

it('opens the native application menu with ArrowDown and ignores other keys', async () => {
  menu = installWindowsMenu()
  const button = createSidebarToggle()
  const otherKey = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
  button.dispatchEvent(otherKey)
  expect(otherKey.defaultPrevented).toBe(false)
  expect(invoke).not.toHaveBeenCalled()

  const arrowDown = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
  button.dispatchEvent(arrowDown)
  expect(arrowDown.defaultPrevented).toBe(true)
  expect(invoke).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.windowsMenu, 'application', 0, 0)
  await vi.waitFor(() => { expect(button.getAttribute('aria-expanded')).toBe('false') })
})

it('does not intercept unrelated buttons', () => {
  menu = installWindowsMenu()
  const button = document.createElement('button')
  document.body.append(button)
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })

  button.dispatchEvent(click)

  expect(click.defaultPrevented).toBe(false)
  expect(invoke).not.toHaveBeenCalled()
})

it('removes the document handlers when disposed', () => {
  menu = installWindowsMenu()
  const button = createSidebarToggle()
  menu.dispose()
  menu = undefined
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })

  button.dispatchEvent(click)

  expect(click.defaultPrevented).toBe(false)
  expect(invoke).not.toHaveBeenCalled()
})

it('clears popup state and reports a rejected native menu request', async () => {
  const error = new Error('popup rejected')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  invoke.mockRejectedValue(error)
  menu = installWindowsMenu()
  const button = createSidebarToggle()

  button.click()

  await vi.waitFor(() => {
    expect(log).toHaveBeenCalledWith('Delta application menu failed', error)
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })
})
