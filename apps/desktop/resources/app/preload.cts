// Narrow product-owned IPC contract: arbitrary channel names are never exposed to Web.
type DesktopIpcChannel = 'delta:runtime-version' | 'delta:open-data-directory' | 'delta:shortcut-read' | 'delta:shortcut-write'
interface DesktopPreloadBridge {
  contextBridge: { exposeInMainWorld(key: string, api: unknown): void }
  ipcRenderer: { invoke(channel: DesktopIpcChannel, ...args: unknown[]): Promise<unknown> }
}
const { contextBridge, ipcRenderer }: DesktopPreloadBridge = require('electron')

const checkRuntimeVersion = () => ipcRenderer.invoke('delta:runtime-version')
const readShortcutConfig = () => ipcRenderer.invoke('delta:shortcut-read')
const writeShortcutConfig = (raw: unknown) => ipcRenderer.invoke('delta:shortcut-write', raw)
contextBridge.exposeInMainWorld('deltaDesktop', Object.freeze({
  checkRuntimeVersion,
  openDataDirectory: () => ipcRenderer.invoke('delta:open-data-directory'),
  readShortcutConfig,
  writeShortcutConfig,
}))

// Only attach desktop controls to the authenticated top-level Web client.
if (window.top === window && location.hostname === '127.0.0.1') {
  window.addEventListener('DOMContentLoaded', () => {
    const labels = {
      zh: ['菜单', '后退', '前进', '关于 Delta', '设置', '退出 Delta', '开始', '工作区文件', '浏览会话工作区的文件', '收起', '让想法成为作品', '模型配置', '添加 API', '开始会话', '定时任务'],
      en: ['Menu', 'Back', 'Forward', 'About Delta', 'Settings', 'Quit Delta', 'Start', 'Workspace files', 'Browse files in this workspace', 'Collapse', 'Turn ideas into work', 'Model settings', 'Add API', 'Start a chat', 'Scheduled tasks'],
    }
    const find = (selector: string) => document.querySelector<HTMLElement>(selector)
    function node<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, className: string): HTMLElementTagNameMap[K] {
      const element = document.createElement(tag)
      element.className = className
      parent.append(element)
      return element
    }
    const translations = new Map<HTMLElement, number>()
    function button(parent: HTMLElement, index: number, action: HTMLButtonElement['onclick'], icon?: string) {
      const element = node(parent, 'button', 'delta-action')
      element.type = 'button'
      if (icon) element.classList.add(`delta-${icon}`)
      translations.set(element, index)
      element.onclick = action
      return element
    }
    const bar = node(document.body, 'header', 'delta-bar')
    const menu = node(document.body, 'div', 'delta-menu')
    menu.popover = 'auto'
    let observedRightPanel: HTMLElement | null = null
    const rightCollapse = node(document.body, 'button', 'delta-right-collapse') as HTMLButtonElement
    rightCollapse.type = 'button'
    rightCollapse.hidden = true
    rightCollapse.onclick = () => observedRightPanel?.querySelector<HTMLElement>('[data-sidebar-right-toggle]')?.click()
    const trigger = button(bar, 0, null, 'hamburger')
    trigger.popoverTargetElement = menu
    button(bar, 1, () => history.back(), 'back')
    button(bar, 2, () => history.forward(), 'forward')
    const about = node(document.body, 'dialog', 'delta-about')
    const version = node(about, 'p', 'delta-version')
    button(about, 9, () => about.close(), 'close')
    button(menu, 3, async () => {
      menu.hidePopover()
      about.showModal()
      version.textContent = 'Delta'
      const runtime = await checkRuntimeVersion().catch(() => null)
      if (typeof runtime === 'string') version.textContent = `Delta · ${runtime}`
    })
    const settings = button(menu, 4, () => {
      if (menu.matches(':popover-open')) menu.hidePopover()
      find('.VOzbGW_trigger')?.click()
    })
    button(menu, 5, () => window.close())
    const rail = node(document.body, 'aside', 'delta-start')
    translations.set(node(rail, 'strong', 'delta-heading'), 6)
    const files = button(rail, 7, () => find('[data-sidebar-right-expand]')?.click(), 'files')
    translations.set(node(files, 'span', 'delta-file-title'), 7)
    translations.set(node(files, 'small', 'delta-caption'), 8)
    const collapse = button(rail, 9, () => {
      const hidden = document.body.toggleAttribute('data-start-hidden')
      collapse.setAttribute('aria-expanded', String(!hidden))
      collapse.title = hidden ? labels[language ?? 'en'][6] : labels[language ?? 'en'][9]
      collapse.setAttribute('aria-label', collapse.title)
    }, 'collapse')
    let language: keyof typeof labels | undefined
    const rightPanelObserver = new ResizeObserver(positionRightCollapse)
    function visibleRightPanel() {
      return [...document.querySelectorAll<HTMLElement>('[data-sidebar-right-open]')].find(panel => {
        const rect = panel.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && !panel.closest('[hidden]')
      }) ?? null
    }
    function positionRightCollapse() {
      const panel = observedRightPanel
      const rect = panel?.getBoundingClientRect()
      const hidden = !rect || rect.width === 0 || rect.height === 0
      if (rightCollapse.hidden !== hidden) rightCollapse.hidden = hidden
      if (rect && !rightCollapse.hidden) {
        rightCollapse.style.left = `${rect.left}px`
        rightCollapse.style.top = `${rect.top + rect.height / 2}px`
      }
    }
    function update() {
      const locale = document.documentElement.lang.startsWith('zh') ? 'zh' : 'en'
      const text = labels[locale]
      const rightPanel = visibleRightPanel()
      if (rightPanel !== observedRightPanel) {
        rightPanelObserver.disconnect()
        observedRightPanel = rightPanel
        if (rightPanel) rightPanelObserver.observe(rightPanel)
      }
      positionRightCollapse()
      rightCollapse.title = locale === 'zh' ? '收起右侧边栏' : 'Collapse right sidebar'
      rightCollapse.setAttribute('aria-label', rightCollapse.title)
      if (language !== locale) {
        language = locale
        for (const [element, index] of translations) {
          if (element.classList.length > 1) {
            element.title = text[index]
            element.setAttribute('aria-label', text[index])
          } else element.textContent = text[index]
        }
      }
      const settingsHidden = !find('.VOzbGW_trigger')
      if (settings.hidden !== settingsHidden) settings.hidden = settingsHidden
      const replace = (selector: string, index: number) => {
        const target = find(selector)
        if (!target) return
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const leaf = walker.currentNode
          if (!(leaf instanceof Text) || !leaf.data.trim()) continue
          if (leaf.data !== text[index]) leaf.data = text[index]
          break
        }
      }
      replace('.pXSMma_titleGroup > span:first-child', 10)
      replace('.zGbnIq_title', 11)
      replace('.zGbnIq_addButton', 12)
      replace('.hHd-Xa_newSessionLabel', 13)
      for (const item of document.querySelectorAll('.VOzbGW_navLabel,.hHd-Xa_panelTitle')) {
        if (['模型', 'Models'].includes(item.textContent ?? '')) item.textContent = text[11]
        if (['自动化任务', 'Automations'].includes(item.textContent ?? '')) item.textContent = text[14]
      }
    }
    let frame: number | undefined
    new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => { frame = undefined; update() })
    }).observe(document.body, { childList: true, subtree: true })
    new MutationObserver(records => {
      if (records.some(({ target }) => !(target instanceof Element)
        || !target.closest('.delta-right-collapse,.delta-menu'))) update()
    }).observe(document.body, {
      attributes: true, subtree: true, attributeFilter: ['data-sidebar-right-open', 'hidden'],
    })
    new MutationObserver(update).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    window.addEventListener('resize', update)
    window.addEventListener('keydown', event => {
      if (event.ctrlKey && event.key === ',' && !settings.hidden && !find('.VOzbGW_panel')) {
        event.preventDefault()
        event.stopImmediatePropagation()
        settings.click()
      }
    }, true)
    update()
  }, { once: true })
}
