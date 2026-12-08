// A trusted remote browser uses the same Host settings service as loopback:
// model configuration and appearance persist across reloads and browsers.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acknowledgeReloadConnectionLoss,
  launchWebScaffold, watchConsole, webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { openSettings, ZH_BROWSER_LOCALE } from './support.ts'

const MODE = webSnapshotMode()

/** @param page - the loaded page. @returns the open Models settings dialog. */
async function openModelSettings(page: Page): Promise<Locator> {
  await page.waitForSelector('#root', { timeout: 30_000 })
  await page.getByRole('textbox', { name: '选择工作区' }).waitFor({ timeout: 30_000 })
  await openSettings(page, 'zh')
  const dialog = page.getByRole('dialog', { name: '设置' })
  await dialog.getByRole('button', { name: '模型配置', exact: true }).click()
  await dialog.getByRole('button', { name: '添加 API', exact: true }).waitFor({ timeout: 15_000 })
  return dialog
}

describe.skipIf(MODE === 'record')('web e2e: trusted remote host preferences', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      remoteAuthority: 'remote.localhost',
    })
    browser = await chromium.launch()
    page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      locale: ZH_BROWSER_LOCALE,
    })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('#root', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /** Reload the page and absorb the one expected reload-time connection loss. */
  async function reloadPage(): Promise<void> {
    const warnings = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warnings)
  }

  it('persists custom API configuration and appearance across reloads and browser contexts', async () => {
    await openSettings(page, 'zh')
    const dialog = page.getByRole('dialog', { name: '设置' })
    await dialog.waitFor({ timeout: 15_000 })
    await dialog.getByRole('button', { name: '模型配置', exact: true }).click()
    await dialog.getByRole('button', { name: '添加 API', exact: true }).click()
    await dialog.getByRole('textbox', { name: 'API 标识', exact: true }).fill('remote-custom')
    await dialog.getByRole('textbox', { name: 'API 地址', exact: true }).fill('https://gateway.remote.example/v1')
    await dialog.getByLabel('API 协议', { exact: true }).selectOption('openai-completions')
    await dialog.getByRole('button', { name: '添加模型', exact: true }).click()
    await dialog.getByRole('textbox', { name: '模型 ID 1', exact: true }).fill('remote-model-01')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.getByText('已保存 remote-custom。', { exact: true }).waitFor({ timeout: 15_000 })
    const settingsPath = join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml')
    await expect.poll(() => readFile(settingsPath, 'utf8'), { timeout: 10_000 }).toContain('remote-custom:')
    await reloadPage()
    await openModelSettings(page)

    await page.emulateMedia({ colorScheme: 'light' })
    await dialog.getByRole('button', { name: '通用设置', exact: true }).click()
    await dialog.getByRole('button', { name: '深色', exact: true }).click()
    await expect.poll(() => page.locator('body').getAttribute('data-delta-dark-theme')).toBe('')
    await expect.poll(() => readFile(settingsPath, 'utf8'), { timeout: 10_000 })
      .toContain('preference: dark')

    await reloadPage()
    await openModelSettings(page)
    await dialog.getByRole('button', { name: '编辑 remote-custom', exact: true }).waitFor({ timeout: 15_000 })
    await expect.poll(() => page.locator('body').getAttribute('data-delta-dark-theme'), { timeout: 15_000 }).toBe('')
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])

    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: ZH_BROWSER_LOCALE,
      colorScheme: 'light',
    })
    try {
      const freshPage = await context.newPage()
      const freshTripwire = watchConsole(freshPage)
      await freshPage.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const freshDialog = await openModelSettings(freshPage)
      await freshDialog.getByRole('button', { name: '编辑 remote-custom', exact: true }).waitFor({ timeout: 15_000 })
      await expect.poll(
        () => freshPage.locator('body').getAttribute('data-delta-dark-theme'),
        { timeout: 15_000 },
      ).toBe('')
      expect(freshTripwire.warnings).toEqual([])
      expect(freshTripwire.pageErrors).toEqual([])
    } finally {
      await context.close()
    }
  }, 180_000)
})
