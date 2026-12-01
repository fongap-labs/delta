// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountSnapshot } from '../src/client/account-contract.ts'
import { AccountOnboarding } from '../src/client/AccountOnboarding.tsx'
import { en } from '../src/client/locales.ts'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'

afterEach(cleanup)

it('offers sign-in while signed out and finishes without an API-key fallback page', () => {
  let account: AccountSnapshot = { view: undefined, details: undefined, avatar: undefined, failed: false }
  const complete = vi.fn()
  const setOnboarding = vi.fn()
  const showLogin = vi.fn()
  const theme: ThemeSnapshot = {
    preference: 'light', fontSizes: { text: 14, code: 14, terminal: 14 },
    fontFamilies: { text: '', code: '', terminal: '' },
    active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 0,
  }
  const props = {
    complete, setOnboarding, showLogin,
    useAccount: <T,>(select: (snapshot: AccountSnapshot) => T) => select(account),
    useTheme: <T,>(select: (snapshot: ThemeSnapshot) => T) => select(theme),
    start: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    hasRunningAccountTasks: vi.fn(async () => false), signOut: vi.fn(async () => {}), avatarFailed: vi.fn(),
    t: (key: keyof typeof en) => en[key],
  }
  const view = render(<AccountOnboarding {...props as unknown as ComponentProps<typeof AccountOnboarding>} />)
  expect(setOnboarding).toHaveBeenCalledWith(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  account = { ...account, view: { status: 'signed-out', attempt: null } }
  view.rerender(<AccountOnboarding {...props as unknown as ComponentProps<typeof AccountOnboarding>} />)
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('dialog')).getByText(en.close, { selector: 'button' }))
  expect(showLogin).toHaveBeenCalledWith(false)
  expect(complete).toHaveBeenCalledOnce()
  account = { ...account, view: { status: 'credential-stored', attempt: null } }
  view.rerender(<AccountOnboarding {...props as unknown as ComponentProps<typeof AccountOnboarding>} />)
  expect(complete).toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  view.unmount()
  expect(setOnboarding).toHaveBeenLastCalledWith(false)
})
