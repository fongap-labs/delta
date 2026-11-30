/**
 * Framework-free boot page and failure report. It remains available when a
 * client plugin fails because React arrives only with the UI renderer.
 * @module @deepseek-ai/dsh-client-web/src/boot-page
 */
import css from './boot-page.module.css'

/** Create a div with one module class and optional text. */
function div(className: string | undefined, text?: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ?? ''
  if (text !== undefined) el.textContent = text
  return el
}

/** Kernel-owned page mounted below the application's root element. */
export class BootPage {
  private root: HTMLDivElement | undefined

  constructor(private readonly container: HTMLElement) {}

  /** Show a localized recovery action without exposing internal package names or errors. */
  fail(): void {
    const language = `${document.documentElement.lang || navigator.language}`.toLowerCase()
    const copy = language.startsWith('zh')
      ? { message: 'Delta 无法启动。请重新加载应用。', retry: '重新加载' }
      : { message: 'Delta could not start. Reload the app to try again.', retry: 'Reload app' }
    const root = div(css.boot)
    root.dataset.deltaBoot = ''
    root.setAttribute('aria-busy', 'false')
    const report = div(css.failed)
    report.setAttribute('role', 'alert')
    report.append(div(css.failedMessage, copy.message))
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = css.retry ?? ''
    retry.textContent = copy.retry
    retry.addEventListener('click', () => { window.location.reload() }, { once: true })
    report.append(retry)
    root.append(report)
    this.root?.remove()
    this.root = root
    this.container.append(root)
  }

  /** Detach the page before or after the UI renderer takes the mount point. */
  dispose(): void {
    this.root?.remove()
    this.root = undefined
  }
}
