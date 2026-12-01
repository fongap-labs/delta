import { useEffect, useId, useRef, useState } from 'react'
import {
  ShortcutKeys, Toast, IconSettingsOutlineRegular, IconUserOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { AccountUiOperations } from './account-contract.ts'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import type {} from './account-ui.ts'
import css from './AccountMenu.module.css'

export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<AccountUiOperations>

/**
 * Foot row: account avatar or the themed Delta mark.
 * @param props - sidebar geometry, settings navigation and account operations.
 * @returns account foot row.
 */
export function AccountMenu({
  subscribeSessionExpired, subscribeModelSignInRequired, wide, settingsShortcut, openSettings, leading,
  useAccount, useTheme, signOut, hasRunningAccountTasks,
  showLogin, start, cancel, avatarFailed, t,
}: AccountMenuProps) {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const shouldSuppressFocusOpen = useRef(false)
  const cardId = useId()
  const [isOpen, setIsOpen] = useState(false)
  const account = useAccount(state => state)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const signedIn = account.view?.status === 'credential-stored'
  const [signInNotice, setSignInNotice] = useState(0)
  useEffect(() => subscribeModelSignInRequired?.(() => { setSignInNotice(value => value + 1) }), [subscribeModelSignInRequired])
  const [expiryNotice, setExpiryNotice] = useState(false)
  useEffect(() => subscribeSessionExpired?.(() => { setExpiryNotice(true) }), [subscribeSessionExpired])
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const requestSignOut = async () => {
    try { setSignOutImpact(await hasRunningAccountTasks()) }
    catch (_error) { setSignOutImpact('unknown') }
  }
  useEffect(() => {
    if (!isOpen) return
    const dismissOutside = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setIsOpen(false)
    }
    const dismissEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setIsOpen(false)
      shouldSuppressFocusOpen.current = document.activeElement !== trigger.current
      trigger.current?.focus({ preventScroll: true })
      shouldSuppressFocusOpen.current = false
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissEscape)
    }
  }, [isOpen])
  const action = signedIn ? t('signOut') : t('signIn')
  const closeAnd = (operation: () => void): void => {
    setIsOpen(false)
    operation()
  }
  return <div className={css.root} data-wide={wide}>
    {signInNotice > 0 && <Toast key={signInNotice} text={t('modelSignInRequired')} onDone={() => { setSignInNotice(0) }} />}
    {expiryNotice && <Toast text={t('sessionExpired')} onDone={() => { setExpiryNotice(false) }} />}
    <div ref={root} className={css.identity} onPointerEnter={() => { setIsOpen(true) }}
      onPointerLeave={(event) => {
        const nextTarget = event.relatedTarget
        if (root.current?.contains(document.activeElement) || (nextTarget instanceof Node && root.current?.contains(nextTarget))) return
        setIsOpen(false)
      }} onFocusCapture={(event) => {
        if ((event.target as EventTarget) === trigger.current && shouldSuppressFocusOpen.current) return
        setIsOpen(true)
      }} onBlurCapture={(event) => {
        const nextTarget = event.relatedTarget
        if (nextTarget instanceof Node && root.current?.contains(nextTarget)) return
        setIsOpen(false)
      }}>
      <button ref={trigger} type="button" className={css.avatarButton} aria-label={t('menu')}
        aria-controls={cardId} aria-expanded={isOpen} onClick={() => { setIsOpen(true) }}>
        <span className={css.avatar} data-avatar-status={account.avatar?.status}>
          {signedIn ? <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} /> : <span className={css.deltaMark} aria-hidden="true" />}
        </span>
      </button>
      {isOpen && <div id={cardId} className={css.card} role="group" aria-label={t('menu')}>
        {leading && <div className={css.cardStatus}>{leading}</div>}
        <div className={css.actions}>
          <button type="button" className={css.action} onClick={() => { closeAnd(() => { openSettings() }) }}>
            <IconSettingsOutlineRegular size={16} />
            <span className={css.actionLabel}>{t('settings')}</span>
            {settingsShortcut?.keys.length ? <ShortcutKeys keys={settingsShortcut.keys} /> : null}
          </button>
          <button type="button" className={css.action} onClick={() => {
            closeAnd(() => { if (signedIn) void requestSignOut(); else void start().catch(() => undefined) })
          }}>
            {signedIn ? <LogoutIcon /> : <IconUserOutlineRegular size={16} />}
            <span className={css.actionLabel}>{action}</span>
          </button>
        </div>
      </div>}
    </div>
    {account.loginVisible && !account.onboarding && <SignInDialog account={account} colorScheme={colorScheme}
      start={start} cancel={cancel} t={t}
      close={() => { showLogin(false) }} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={() => { setSignOutImpact(undefined) }} t={t} />}
  </div>
}
