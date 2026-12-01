/** Coordinates the first-run setup flow. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { OnboardingSurface } from './OnboardingSurface.tsx'
import type { DesktopOnboardingProps } from './onboarding-contract.ts'
import { OnboardingWelcomeStep } from './OnboardingWelcomeStep.tsx'
import { OnboardingPurposeStep } from './OnboardingPurposeStep.tsx'
import { OnboardingProcessStep } from './OnboardingProcessStep.tsx'
import { OnboardingConfirmation } from './OnboardingConfirmation.tsx'
import backIcon from './assets/onboarding-back.svg'
import css from './DesktopOnboarding.module.css'

/**
 * @param props - saved choices, localized copy, and setup actions.
 * @returns the active first-run page.
 */
export function DesktopOnboarding({
  state, update, complete, retry, t, locale, exiting = false,
}: DesktopOnboardingProps) {
  const [isSkipConfirmationOpen, setIsSkipConfirmationOpen] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const page = useRef<HTMLElement>(null)
  const progress = state.progress
  const targetStep = progress.step
  const [step, setStep] = useState(targetStep)
  const busy = state.status === 'loading' || state.status === 'saving' || exiting || step !== targetStep
  useEffect(() => {
    if (step === targetStep) return
    const element = page.current
    if (!state.visible || element?.animate === undefined || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setStep(targetStep)
      return
    }
    const animation = element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 40, fill: 'forwards', easing: 'ease-out' })
    void animation.finished.then(() => { setStep(targetStep) }, (_error: unknown) => {
      // A newer step or unmount cancels this visual transition.
    })
    return () => { animation.cancel() }
  }, [targetStep, step, state.visible])
  useEffect(() => { heading.current?.focus() }, [step])
  if (state.visible && state.status === 'loading') return <OnboardingSurface>
    <div className={css.loading} role="status">{t('onboardingLoading')}</div>
  </OnboardingSurface>
  if (!state.visible || step === 'done') return null
  const go = (next: 'welcome' | 'purpose' | 'process') => { void update({ step: next }) }
  const purposeNext = () => {
    if (progress.purpose === 'office') void complete('completed')
    else go('process')
  }
  return <>
    <OnboardingSurface exiting={exiting}>
      <section key={step} ref={page} className={`${css.page} ${isSkipConfirmationOpen ? css.blurred : ''}`} data-desktop-onboarding={step} lang={locale} aria-labelledby="desktop-onboarding-title" aria-busy={busy}>
        {step === 'welcome' && <OnboardingWelcomeStep t={t} locale={locale} heading={heading} busy={busy} onStart={() => { go('purpose') }} />}
        {step === 'purpose' && <OnboardingPurposeStep t={t} heading={heading} busy={busy} purpose={progress.purpose}
          onSelect={(purpose) => { void update({ purpose }) }} onContinue={() => { purposeNext() }} />}
        {step === 'process' && <OnboardingProcessStep t={t} heading={heading} busy={busy} process={progress.process}
          onSelect={(process) => { void update({ process }) }} onComplete={() => { void complete('completed') }} />}
        {state.error !== null && <div className={css.status} role="alert">{t('onboardingSaveFailed')}<Button disabled={busy} onClick={() => { void retry() }}>{t('onboardingRetry')}</Button></div>}
        {step !== 'welcome' && <footer className={css.navigation}>
          <button type="button" disabled={busy} onClick={() => { go(step === 'purpose' ? 'welcome' : 'purpose') }}><span className={css.backIcon} style={{ maskImage: `url(${backIcon})` }} aria-hidden="true" />{t('onboardingBack')}</button>
          <button type="button" disabled={busy} onClick={() => { setIsSkipConfirmationOpen(true) }}>{t('onboardingSkip')}</button>
        </footer>}
      </section>
    </OnboardingSurface>
    {isSkipConfirmationOpen && <OnboardingConfirmation t={t} busy={busy}
      onClose={() => { setIsSkipConfirmationOpen(false) }}
      onSkip={() => { void complete('skipped').then(() => { setIsSkipConfirmationOpen(false) }) }} />}
  </>
}
