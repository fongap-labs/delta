/** Shared account presentation facts and actions. */
import type { AccountDetails, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { AccountAvatarSnapshot } from './account-avatar.ts'
import type { SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'

/** Safe account state shared by the launcher, notices and login dialog. */
export interface AccountSnapshot {
  view: AccountView | undefined
  details: Partial<Pick<AccountDetails, 'profile'>> | undefined
  avatar: AccountAvatarSnapshot | undefined
  failed: boolean
  loginVisible?: boolean
  loginFailed?: boolean
  onboarding?: boolean
  desktopOnboardingVisible?: boolean
}

/** Host actions shared by account UI components. */
export interface AccountUiOperations {
  avatarFailed: (snapshot: AccountAvatarSnapshot) => void
  subscribeSessionExpired?: (listener: () => void) => () => void
  subscribeModelSignInRequired?: (listener: () => void) => () => void
  hooks: {
    account: HostObservable<AccountSnapshot>
    theme: HostObservable<ThemeSnapshot>
  }
  showLogin: (visible: boolean) => void
  setOnboarding: (active: boolean) => void
  start: () => Promise<void>
  cancel: (id: SignInAttemptId) => Promise<void>
  hasRunningAccountTasks: () => Promise<boolean>
  signOut: () => Promise<void>
}
