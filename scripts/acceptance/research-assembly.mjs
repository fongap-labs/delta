/**
 * Memory/Research independent assembly acceptance (R-A02, R-A03, R-A05, R-A06).
 *
 * Boots the clean-room engine with each Memory/Research enable combination and
 * asserts the mounted services and the `research_evidence` tool registration,
 * then removes every Research package copy and proves the engine still starts
 * with Memory alone. Run `pnpm run build` first.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { prepareCleanEngine } from './engine-clean-room.mjs'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** Run one probe capturing both streams, so Loader errors on stderr stay visible. */
function runBoth(args, cwd, env) {
  const result = spawnSync(process.execPath, args, {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 10 * 60 * 1000,
  })
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`
}

const PROBE = `
import { join } from 'node:path'

const { boot } = await import('@deepseek-ai/dsh-app-boot')
const ctx = await boot('assembly-gate', join(process.cwd(), 'cordis.yml'), [], async (host) => {
  host.provide('appReady', { onReady: listener => { listener(); return () => {} } })
})
const report = {
  memory: ctx.get('delta-memory') !== undefined,
  research: ctx.get('delta-research') !== undefined,
  researchTool: ctx.get('tools')?.schemas().some(schema => schema.name === 'research_evidence') ?? false,
}
console.log('assembly ' + JSON.stringify(report))
await ctx.fiber.dispose()
`

/** Engine rows every assembly needs, with the configs the base profile gives them. */
function engineRows(home) {
  const path = name => join(home, name).replace(/\\/gu, '/')
  return [
    `- name: '@deepseek-ai/cordis-plugin-timer'`,
    `- name: '@deepseek-ai/dsh-session'`,
    `- name: '@deepseek-ai/dsh-session-projection'`,
    `- name: '@deepseek-ai/dsh-session-persistence-jsonl'`,
    '  config:',
    `    root: '${path('sessions')}'`,
    `- name: '@deepseek-ai/dsh-tools'`,
    `- name: '@deepseek-ai/dsh-system-prompt'`,
    `- name: '@deepseek-ai/dsh-storage'`,
    `- name: '@deepseek-ai/dsh-storage-json'`,
    '  config:',
    `    root: '${path('storages')}'`,
    `- name: '@deepseek-ai/dsh-storage-domain'`,
    '  config:',
    '    backend: json',
    `- name: '@deepseek-ai/dsh-workspace'`,
    `- name: '@deepseek-ai/dsh-user-approval'`,
    `- name: '@deepseek-ai/dsh-agent'`,
  ]
}

/** Boot one assembly and return the probe report together with its output lines. */
function assemble(root, label, { memory, research, replacement }) {
  const home = join(root, `home-${label}`)
  const workspace = join(root, `workspace-${label}`)
  mkdirSync(workspace, { recursive: true })
  const rows = [
    ...engineRows(home),
    `- name: '@delta/memory'`,
    ...memory ? [] : ['  disabled: true'],
    ...replacement === undefined
      ? [`- name: '@delta/research'`, ...research ? [] : ['  disabled: true']]
      : [`- name: '${pathToFileURL(replacement).href}'`],
  ]
  writeFileSync(join(workspace, 'cordis.yml'), `${rows.join('\n')}\n`)
  const result = runBoth([join(root, 'assembly-probe.mjs')], workspace, {
    DELTA_HOME: home,
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(home, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
    DEEPSEEK_API_KEY: '',
  })
  const line = result.split(/\r?\n/u).find(candidate => candidate.startsWith('assembly '))
  if (line === undefined) throw new Error(`${label}: the probe reported no assembly result\n${result.slice(-1500)}`)
  return { report: JSON.parse(line.slice('assembly '.length)), resultLines: result.split(/\r?\n/u) }
}

const root = prepareCleanEngine()
try {
  writeFileSync(join(root, 'assembly-probe.mjs'), PROBE)
  const replacement = join(root, 'research-replacement.mjs')
  writeFileSync(replacement, readFileSync(join(REPO_ROOT, 'scripts', 'acceptance', 'fixtures', 'research-replacement.mjs')))
  const combinations = [
    { label: 'both', memory: true, research: true, expected: { memory: true, research: true, researchTool: true } },
    { label: 'memory-only', memory: true, research: false, expected: { memory: true, research: false, researchTool: false } },
    { label: 'research-only', memory: false, research: true, expected: { memory: false, research: true, researchTool: true } },
    { label: 'neither', memory: false, research: false, expected: { memory: false, research: false, researchTool: false } },
    { label: 'replacement', memory: false, research: false, replacement, expected: { memory: false, research: false, researchTool: true } },
  ]
  let failures = 0
  for (const combination of combinations) {
    const { report, resultLines } = assemble(root, combination.label, combination)
    const mismatches = Object.entries(combination.expected).filter(([key, value]) => report[key] !== value)
    if (mismatches.length === 0) {
      console.log(`research-assembly: ${combination.label} passed ${JSON.stringify(report)}`)
    } else {
      failures += 1
      const diagnostics = resultLines
        .filter(line => /pending|failed|warning|Error/u.test(line))
        .slice(-12)
        .join('\n')
      console.log(`research-assembly: ${combination.label} FAILED expected ${JSON.stringify(combination.expected)} got ${JSON.stringify(report)}\n${diagnostics}`)
    }
  }

  // R-A06 physical trim: no Research package copy remains, Memory alone still starts.
  const modules = join(root, 'node_modules')
  const stack = [modules]
  let removed = 0
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.name === 'research' && dir.endsWith(join('@delta'))) {
        rmSync(full, { recursive: true, force: true })
        removed += 1
        continue
      }
      if (entry.isDirectory()) stack.push(full)
    }
  }
  if (removed === 0) throw new Error('no @delta/research package copy was found to remove')
  const { report: trimmed } = assemble(root, 'trimmed', { memory: true, research: false })
  if (trimmed.memory !== true || trimmed.research !== false) throw new Error(`trimmed assembly failed: ${JSON.stringify(trimmed)}`)
  console.log(`research-assembly: physical trim passed after removing ${removed} Research copy(ies)`)
  if (failures > 0) process.exitCode = 1
  else console.log('research-assembly ok')
} finally {
  rmSync(root, { recursive: true, force: true })
}
