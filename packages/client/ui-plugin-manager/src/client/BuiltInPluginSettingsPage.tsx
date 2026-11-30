import type { ReactNode } from 'react'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConfigLedger } from './config-ledger.ts'
import type { PluginManagerFace } from './manager-store.ts'
import type { ConfigPageForm } from './slot-contract.ts'
import css from './BuiltInPluginSettingsPage.module.css'

type BuiltInPluginSettingsFace = Pick<PluginManagerFace, 'configForm'> & {
  readonly hooks: Pick<PluginManagerFace['hooks'], 'configLedger' | 'configurations'>
}

export type BuiltInPluginSettingsPageProps = PropsRuntime<'settings.section'>
  & PropsLocale<'pluginManager'>
  & PropsRenderSlots<'plugins.item'>
  & InjectFace<BuiltInPluginSettingsFace>

function formFor(
  id: string,
  configurations: readonly Pick<SettingsNamespaceView, 'ns'>[] | undefined,
  getForm: PluginManagerFace['configForm'],
): ConfigPageForm | undefined {
  if (!configurations?.some(view => view.ns === id)) return undefined
  const form = getForm<Record<string, unknown>>(id)
  return { state: form.getSnapshot(), mutate: (ops, revision) => form.mutate(ops, revision) }
}

export function BuiltInPluginSettingsPage(props: BuiltInPluginSettingsPageProps): ReactNode {
  const ledger = props.useConfigLedger(snapshot => snapshot as ConfigLedger)
  const configurations = props.useConfigurations(snapshot => snapshot.view?.namespaces)
  const items = ledger.items

  return (
    <main className={css.root} data-built-in-plugin-settings>
      <h1 className={css.title}>{props.t('settingsEntry')}</h1>
      {items.length === 0
        ? <p className={css.empty}>{props.t('builtInEmpty')}</p>
        : (
          <div className={css.items}>
            {items.map(item => (
              <section className={css.item} key={item.id} data-built-in-plugin={item.id}>
                <h2 className={css.itemTitle}>{item.label}</h2>
                <p className={css.summary}>
                  {props.renderSlot('plugins.item', { view: 'summary' }, { only: item.id })}
                </p>
                <div className={css.form}>
                  {props.renderSlot('plugins.item', {
                    view: 'page',
                    form: formFor(item.id, configurations, props.configForm),
                  }, { only: item.id })}
                </div>
              </section>
            ))}
          </div>
        )}
    </main>
  )
}
