// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountSnapshot } from '../src/client/account-contract.ts'
import { AccountOnboarding } from '../src/client/AccountOnboarding.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('offers sign-in while signed out and finishes without an API-key fallback page', () => {
  let account: AccountSnapshot = { view: undefined, details: undefined, avatar: undefined, failed: false }
  const complete = vi.fn()
  const setOnboarding = vi.fn()
  const showLogin = vi.fn()
  const props = {
    complete, setOnboarding, showLogin,
    useAccount: <T,>(select: (snapshot: AccountSnapshot) => T) => select(account),
    useTheme: <T,>(select: (snapshot: { active: { colorScheme: 'light' } }) => T) => select({ active: { colorScheme: 'light' } }),
    start: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    hasRunningAccountTasks: vi.fn(async () => false), signOut: vi.fn(async () => {}), avatarFailed: vi.fn(),
    t: (key: keyof typeof en) => en[key],
  }
  const view = render(<AccountOnboarding {...props as never} />)
  expect(setOnboarding).toHaveBeenCalledWith(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  account = { ...account, view: { status: 'signed-out', attempt: null } }
  view.rerender(<AccountOnboarding {...props as never} />)
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  expect(showLogin).toHaveBeenCalledWith(false)
  expect(complete).toHaveBeenCalledOnce()
  account = { ...account, view: { status: 'credential-stored', attempt: null } }
  view.rerender(<AccountOnboarding {...props as never} />)
  expect(complete).toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  view.unmount()
  expect(setOnboarding).toHaveBeenLastCalledWith(false)
})
