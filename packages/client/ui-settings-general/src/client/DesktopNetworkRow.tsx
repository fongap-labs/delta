/** Desktop General Settings selector for Delta outbound connections. */

import { useEffect, useState } from 'react'
import { Menu, IconChevronDownOutlineRegular, IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { DesktopNetworkPreference } from '../types.ts'
import type { DesktopNetworkSource } from './desktop-network-source.ts'
import css from './DesktopNetworkRow.module.css'

export interface DesktopNetworkRowInjected {
  hooks: { network: DesktopNetworkSource['store'] }
  select(preference: DesktopNetworkPreference): Promise<boolean>
}

function isValidProxyDraft(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
      && url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === ''
  } catch (_error) {
    return false
  }
}

export function DesktopNetworkRow({ useNetwork, select, t }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<DesktopNetworkRowInjected>) {
  const state = useNetwork(value => value)
  const preference = state.preference
  const [isOpen, setIsOpen] = useState(false)
  const [isEditingProxy, setIsEditingProxy] = useState(false)
  const [proxyUrl, setProxyUrl] = useState('')
  useEffect(() => {
    if (preference?.mode === 'proxy') setProxyUrl(preference.proxyUrl)
  }, [preference])
  const mode = isEditingProxy ? 'proxy' : preference?.mode ?? 'system'
  const label = t(`desktop.network.${mode}`)
  const isBusy = state.isBusy
  return <div className={css.root} role="group" aria-label={t('desktop.network.title')}>
    <div className={css.row}>
      <div className={css.text}>
        <div className={css.title}>{t('desktop.network.title')}</div>
        <div className={css.description}>{t('desktop.network.description')}</div>
        {state.hasFailed && <div role="alert">{t('desktop.network.error')}</div>}
      </div>
      <Menu open={isOpen} onClose={() => { setIsOpen(false) }} portal align="end"
        selectedId={preference?.mode ?? 'system'}
        items={[
          { id: 'system', label: t('desktop.network.system') },
          { id: 'direct', label: t('desktop.network.direct') },
          { id: 'proxy', label: t('desktop.network.proxy') },
        ]}
        onSelect={(id) => {
          setIsOpen(false)
          if (id === 'proxy') {
            setProxyUrl(preference?.mode === 'proxy' ? preference.proxyUrl : '')
            setIsEditingProxy(true)
          } else {
            setIsEditingProxy(false)
            void select({ mode: id as 'system' | 'direct' })
          }
        }}
        anchor={<button type="button" className={css.selector} disabled={isBusy || preference === undefined}
          aria-busy={isBusy} aria-label={t('desktop.network.title')} aria-haspopup="menu" aria-expanded={isOpen}
          onClick={() => { setIsOpen(!isOpen) }}>
          {isBusy && <IconLoadingOutlineRegular className={css.spinner} />}
          {label}<IconChevronDownOutlineRegular className={css.chevron} />
        </button>} />
    </div>
    {(mode === 'proxy' || preference?.mode === 'proxy') && <div className={css.proxyInput}>
      <div className={css.proxyForm}>
        <label className={css.proxyLabel} htmlFor="desktop-network-proxy-url">{t('desktop.network.proxyUrl')}</label>
        <input id="desktop-network-proxy-url" type="url" autoComplete="url" spellCheck={false}
          value={proxyUrl} placeholder={t('desktop.network.proxyUrlPlaceholder')} disabled={isBusy}
          onChange={(event) => { setProxyUrl(event.currentTarget.value) }} />
        <button type="button" className={css.apply} disabled={isBusy || !isValidProxyDraft(proxyUrl)}
          onClick={() => {
            void select({ mode: 'proxy', proxyUrl: proxyUrl.trim() }).then((applied) => {
              if (applied) setIsEditingProxy(false)
            })
          }}>{t('desktop.network.apply')}</button>
        <div className={css.proxyHint}>{t('desktop.network.proxyUrlHint')}</div>
      </div>
    </div>}
  </div>
}
