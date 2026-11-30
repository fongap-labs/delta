import { useEffect, useId, useRef, useState } from 'react'
import {
  ShortcutKeys, Toast, IconSettingsOutlineRegular, IconUserOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import { formatBalance } from './formatBalance.ts'
import type {} from './account-ui.ts'
import css from './AccountMenu.module.css'

export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>

/**
 * Foot row: 24px avatar or account icon on the left, with icon actions on the right.
 * Balance shows only in the hover card; nothing is persisted. No spend endpoint exists, so no spend row.
 * @param props - sidebar geometry, settings navigation and account operations.
 * @returns account foot row.
 */
export function AccountMenu({
  subscribeSessionExpired, subscribeModelSignInRequired, wide, settingsShortcut, openSettings, openOnboarding, settingsOpen, leading,
  useAccount, useTheme, signOut, hasRunningAccountTasks, refreshAccount,
  showLogin, start, cancel, avatarFailed, t,
}: AccountMenuProps) {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const suppressFocusOpen = useRef(false)
  const cardId = useId()
  const [isOpen, setIsOpen] = useState(false)
  const settingsWasOpen = useRef(false)
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current) void refreshAccount()
    settingsWasOpen.current = settingsOpen
  }, [refreshAccount, settingsOpen])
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
      suppressFocusOpen.current = document.activeElement !== trigger.current
      trigger.current?.focus({ preventScroll: true })
      suppressFocusOpen.current = false
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissEscape)
    }
  }, [isOpen])
  const wallets = account.details?.balance?.status === 'ready' ? account.details.balance.value : undefined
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
        if (root.current?.contains(document.activeElement) || root.current?.contains(event.relatedTarget as Node | null)) return
        setIsOpen(false)
      }} onFocusCapture={(event) => {
        if ((event.target as EventTarget) === trigger.current && suppressFocusOpen.current) return
        setIsOpen(true)
      }} onBlurCapture={(event) => {
        if (root.current?.contains(event.relatedTarget as Node | null)) return
        setIsOpen(false)
      }}>
      <button ref={trigger} type="button" className={css.avatarButton} aria-label={t('menu')}
        aria-controls={cardId} aria-expanded={isOpen} onClick={() => { setIsOpen(true) }}>
        <span className={css.avatar} data-avatar-status={account.avatar?.status}>
          {signedIn ? <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} /> : <IconUserOutlineRegular size={24} />}
        </span>
      </button>
      {isOpen && <div id={cardId} className={css.card} role="group" aria-label={t('menu')}>
        {signedIn && <div className={css.cardSummary}>
          <span>{t('balance')}</span>
          <span>{wallets !== undefined && wallets.length > 0
            ? wallets.map(w => formatBalance(w.balance, w.currency === 'CNY' ? '¥' : '$')).join(' ')
            : t('balanceUnavailable')}</span>
        </div>}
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
      close={() => { showLogin(false) }} useApiKey={() => { showLogin(false); openOnboarding('deepseek-official') }} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={() => { setSignOutImpact(undefined) }} t={t} />}
  </div>
}
