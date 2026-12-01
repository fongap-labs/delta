// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DesktopOnboardingProps, DesktopOnboardingState } from '../src/client/onboarding-contract.ts'
import { DesktopOnboarding } from '../src/client/DesktopOnboarding.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function mount(step: DesktopOnboardingState['progress']['step'] = 'welcome', status: DesktopOnboardingState['status'] = 'ready',
  purpose: DesktopOnboardingState['progress']['purpose'] = null, process: DesktopOnboardingState['progress']['process'] = null) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addListener() {}, removeListener() {} }))
  const update = vi.fn(async () => true)
  const complete = vi.fn(async () => true)
  const retry = vi.fn(async () => true)
  const state: DesktopOnboardingState = {
    status, visible: true, error: null,
    progress: { version: 1, step, purpose, process, completion: null, usage: 'compact', developerTools: false },
  }
  const props: DesktopOnboardingProps = { state, update, complete, retry, locale: 'en', t: key => en[key] }
  const view = render(<DesktopOnboarding {...props} />)
  return { view, state, update, complete, retry }
}

it('starts the Delta introduction and proceeds to purpose without a billing step', () => {
  const { update } = mount()
  fireEvent.click(screen.getByRole('button', { name: en.onboardingStart }))
  expect(update).toHaveBeenCalledWith({ step: 'purpose' })
})

it('finishes the office path directly from purpose selection', () => {
  const { complete } = mount('purpose', 'ready', 'office')
  fireEvent.click(screen.getByRole('button', { name: en.onboardingContinue }))
  expect(complete).toHaveBeenCalledWith('completed')
})

it('requires a process choice for development work and supports keyboard selection', () => {
  const { view, update, complete } = mount('process', 'ready', 'development')
  const standard = screen.getByRole('radio', { name: /standard/i })
  fireEvent.keyDown(standard, { key: 'ArrowRight' })
  expect(update).toHaveBeenCalledWith({ process: 'detailed' })
  view.rerender(<DesktopOnboarding {...{
    state: { ...mountState('process', 'development', 'detailed') }, update, complete,
    retry: vi.fn(async () => true), locale: 'en', t: (key: keyof typeof en) => en[key],
  }} />)
  fireEvent.click(screen.getByRole('button', { name: en.onboardingEnter }))
  expect(complete).toHaveBeenCalledWith('completed')
})

it('confirms skip, lets the user continue setup, and completes only after confirmation', async () => {
  const { complete } = mount('purpose', 'ready', 'development')
  fireEvent.click(screen.getByRole('button', { name: en.onboardingSkip }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.onboardingKeepSetting }))
  expect(complete).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.onboardingSkip }))
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: en.onboardingEnter }).at(-1)!) })
  expect(complete).toHaveBeenCalledWith('skipped')
})

it('shows loading and hides a finished introduction', () => {
  const loading = mount('welcome', 'loading')
  expect(screen.getByRole('status').textContent).toBe(en.onboardingLoading)
  loading.view.unmount()
  mount('done')
  expect(document.querySelector('[data-desktop-onboarding]')).toBeNull()
})

function mountState(step: DesktopOnboardingState['progress']['step'], purpose: DesktopOnboardingState['progress']['purpose'],
  process: DesktopOnboardingState['progress']['process']): DesktopOnboardingState {
  return {
    status: 'ready', visible: true, error: null,
    progress: { version: 1, step, purpose, process, completion: null, usage: 'compact', developerTools: false },
  }
}
