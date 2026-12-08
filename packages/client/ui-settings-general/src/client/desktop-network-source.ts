/** One shell-owned network preference shared by Settings views. */

import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DesktopNetworkBridge, DesktopNetworkPreference } from '../types.ts'

/** Observable view of the shell-owned desktop network preference. */
export interface DesktopNetworkSnapshot {
  readonly preference?: DesktopNetworkPreference
  readonly isBusy: boolean
  readonly hasFailed: boolean
}

/** Read, mutate and subscribe to the shell-owned network preference. */
export class DesktopNetworkSource {
  /** Snapshot store consumed by Settings views. */
  readonly store = createSnapshotStore<DesktopNetworkSnapshot>({ isBusy: false, hasFailed: false })
  private readonly lifecycle = { isLive: true }
  private revision = 0
  private readonly unsubscribe: () => void

  constructor(private readonly bridge: DesktopNetworkBridge) {
    this.unsubscribe = bridge.subscribe((preference) => {
      if (!this.lifecycle.isLive) return
      this.revision++
      this.store.set({ preference, isBusy: false, hasFailed: false })
    })
    void bridge.get().then((preference) => {
      if (this.lifecycle.isLive && this.revision === 0) this.store.set({ preference, isBusy: false, hasFailed: false })
    }, () => {
      if (this.lifecycle.isLive && this.revision === 0) this.store.set({ isBusy: false, hasFailed: true })
    })
  }

  /** Select a desktop network route through the shell bridge.
   * @param preference - route selected by the user.
   * @returns whether the bridge accepted the selection.
   */
  async select(preference: DesktopNetworkPreference): Promise<boolean> {
    if (!this.lifecycle.isLive || this.store.getSnapshot().isBusy) return false
    const revision = this.revision
    this.store.set({ ...this.store.getSnapshot(), isBusy: true, hasFailed: false })
    try {
      const accepted = await this.bridge.set(preference)
      if (!this.isCurrent()) return false
      if (revision === this.revision) {
        this.revision++
        this.store.set({ preference: accepted, isBusy: false, hasFailed: false })
      } else this.store.set({ ...this.store.getSnapshot(), isBusy: false })
      return true
    } catch (_error) {
      if (this.isCurrent()) this.store.set({ ...this.store.getSnapshot(), isBusy: false, hasFailed: true })
      return false
    }
  }

  /** Stop observing shell updates and ignore any pending bridge reply. */
  dispose(): void {
    this.lifecycle.isLive = false
    this.unsubscribe()
  }

  private isCurrent(): boolean {
    return this.lifecycle.isLive
  }
}
