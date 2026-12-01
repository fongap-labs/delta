// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountMenu } from '../src/client/AccountMenu.tsx'
import type { AccountSnapshot, AccountUiOperations } from '../src/client/account-contract.ts'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'

afterEach(cleanup)

function mount(status: 'signed-out' | 'credential-stored' = 'signed-out') {
  const account: AccountSnapshot = {
    view: { status, attempt: null }, details: undefined, avatar: undefined, failed: false,
  }
  const openSettings = vi.fn()
  const start = vi.fn(async () => {})
  const theme: ThemeSnapshot = {
    preference: 'light', fontSizes: { text: 14, code: 14, terminal: 14 },
    fontFamilies: { text: '', code: '', terminal: '' },
    active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 0,
  }
  const operations: AccountUiOperations = {
    avatarFailed: vi.fn(),
    hooks: {
      account: { getSnapshot: () => account, subscribe: () => () => {} },
      theme: { getSnapshot: () => theme, subscribe: () => () => {} },
    },
    showLogin: vi.fn(), setOnboarding: vi.fn(), start, cancel: vi.fn(async () => {}),
    hasRunningAccountTasks: vi.fn(async () => false), signOut: vi.fn(async () => {}),
  }
  const props = {
    ...operations,
    wide: true,
    settingsShortcut: undefined,
    openSettings,
    useAccount: <T,>(select: (snapshot: AccountSnapshot) => T) => select(account),
    useTheme: <T,>(select: (snapshot: ThemeSnapshot) => T) => select(theme),
    t: (key: string) => key,
  }
  render(<AccountMenu {...props as unknown as ComponentProps<typeof AccountMenu>} />)
  return { account, openSettings, operations, start }
}

it('opens the same account menu on hover and click and shows the Delta mark while signed out', () => {
  mount()
  const trigger = screen.getByRole('button', { name: 'menu' })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(trigger.querySelector('[aria-hidden="true"]')).not.toBeNull()
  fireEvent.pointerEnter(trigger.parentElement!)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  fireEvent.pointerLeave(trigger.parentElement!)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('button', { name: 'signIn' })).toBeTruthy()
})

it('opens Delta settings from the account menu', () => {
  const { openSettings } = mount()
  fireEvent.click(screen.getByRole('button', { name: 'menu' }))
  fireEvent.click(screen.getByRole('button', { name: /settings/ }))
  expect(openSettings).toHaveBeenCalledOnce()
})

it('starts account sign-in from the menu without opening a separate page', () => {
  const { start } = mount()
  fireEvent.click(screen.getByRole('button', { name: 'menu' }))
  fireEvent.click(screen.getByRole('button', { name: 'signIn' }))
  expect(start).toHaveBeenCalledOnce()
})

it('keeps the signed-in account action in the same menu', () => {
  const { operations } = mount('credential-stored')
  fireEvent.click(screen.getByRole('button', { name: 'menu' }))
  fireEvent.click(screen.getByRole('button', { name: 'signOut' }))
  expect(operations.hasRunningAccountTasks).toHaveBeenCalledOnce()
})
