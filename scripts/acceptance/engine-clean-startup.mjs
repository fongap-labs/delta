/**
 * P1 clean-directory engine startup acceptance.
 *
 * Prepares a clean engine directory outside the repository (see
 * engine-clean-room.mjs), then boots a minimal engine plugin set from it and
 * asserts every Loader entry resolves inside it. Run `pnpm run build` first.
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { prepareCleanEngine, run } from './engine-clean-room.mjs'

const EXPECTED = 'clean-startup entries=15 resolved=14 active=15'

const PROBE = `
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const plugins = [
  '@deepseek-ai/cordis-plugin-timer',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-projection',
  '@deepseek-ai/dsh-shell',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/dsh-subprocess-local',
  '@deepseek-ai/dsh-fs-local',
  '@deepseek-ai/dsh-working-directory',
  '@deepseek-ai/dsh-system-prompt',
  '@deepseek-ai/dsh-user-questions',
  '@deepseek-ai/dsh-user-approval',
]
writeFileSync(join(root, 'cordis.yml'), plugins.map(name => "- name: '" + name + "'").join('\\n') + '\\n')

const { boot } = await import('@deepseek-ai/dsh-app-boot')
const timeout = setTimeout(() => {
  console.error('clean-startup timeout: boot did not settle within 120s')
  process.exit(1)
}, 120_000)
try {
  const ctx = await boot('clean-startup', join(root, 'cordis.yml'), [], async (host) => {
    host.provide('appReady', { onReady: listener => { listener(); return () => {} } })
  })
  const entries = [...ctx.loader.entries()]
  const prefix = pathToFileURL(root).href
  let checked = 0
  for (const entry of entries) {
    const name = entry.options.name
    if (name === undefined || /^[a-z][a-z0-9+.-]*:/iu.test(name)) continue
    let resolved
    try {
      resolved = import.meta.resolve(name)
    } catch (error) {
      throw new Error('entry does not resolve: ' + name + ' (' + (error?.code ?? error) + ')')
    }
    if (!resolved.startsWith(prefix)) throw new Error('entry resolves outside the clean directory: ' + name + ' -> ' + resolved)
    checked += 1
  }
  const active = entries.filter(entry => entry.fiber?.state === 2).length
  console.log('clean-startup entries=' + entries.length + ' resolved=' + checked + ' active=' + active)
  await ctx.fiber.dispose()
  console.log('clean-startup ok')
} finally {
  clearTimeout(timeout)
}
`

const root = prepareCleanEngine()
try {
  const cli = join(root, 'lib', 'bin.js')
  if (!existsSync(cli)) throw new Error('deployed CLI entry is missing')
  const version = run(process.execPath, [cli, '--version'], root).trim()
  console.log(`engine-clean-startup: deployed CLI ${version} runs from ${root}`)

  writeFileSync(join(root, 'boot-probe.mjs'), PROBE)
  const output = run(process.execPath, [join(root, 'boot-probe.mjs')], root, {
    DELTA_HOME: join(root, 'home'),
    DSH_HOME: join(root, 'home'),
  })
  const lines = output.trim().split(/\r?\n/u)
  for (const line of lines) if (line.startsWith('clean-startup')) console.log(line)
  if (!lines.includes(EXPECTED)) throw new Error(`boot probe reported unexpected startup shape; expected "${EXPECTED}"`)
  if (!lines.includes('clean-startup ok')) throw new Error('boot probe did not report success')
} finally {
  rmSync(root, { recursive: true, force: true })
}
