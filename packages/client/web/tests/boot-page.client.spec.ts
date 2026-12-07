// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { BootPage } from '../src/boot-page.ts'

afterEach(() => { document.body.innerHTML = '' })

function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  return { el, page: new BootPage(el) }
}

describe('BootPage', () => {
  it('does not draw a transition page while the application loads', () => {
    const { el } = mount()
    expect(el.childNodes).toHaveLength(0)
    expect(el.querySelector('[data-delta-boot-spinner]')).toBeNull()
  })

  it('shows a localized retry action without exposing internal failure text', () => {
    const { el, page } = mount()
    document.documentElement.lang = 'zh-CN'
    page.fail()
    expect(el.textContent).toContain('Delta 无法启动。请重新加载应用。')
    expect(el.textContent).toContain('重新加载')
    expect(el.textContent).not.toContain('dsh-client')
    expect(el.firstElementChild?.getAttribute('aria-busy')).toBe('false')
  })

  it('detaches on disposal', () => {
    const { el, page } = mount()
    page.dispose()
    expect(el.childNodes).toHaveLength(0)
  })
})
