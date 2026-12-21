/**
 * P1 clean-directory engine startup acceptance.
 *
 * Deploys the CLI runtime closure outside the repository with pnpm, completes
 * the deployed runtime root with the local packages the deploy graph leaves
 * out (the explicit root dependency list prepare-dsh builds for the production
 * runtime), then boots a minimal engine plugin set from that directory and
 * asserts every Loader entry resolves inside it.
 *
 * The repository, its vendor tree and its node_modules are never on the
 * runtime module resolution path: only the built CLI artifacts and the pnpm
 * store feed the clean directory. Run `pnpm run build` first.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const ENTRY = join(REPO_ROOT, 'apps', 'cli', 'lib', 'bin.js')
const PNPM_CANDIDATES = [
  join(REPO_ROOT, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  join(REPO_ROOT, 'apps', 'desktop', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
]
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

function run(command, args, cwd, env = {}) {
  return execFileSync(command, args, {
    cwd, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true, timeout: 10 * 60 * 1000,
  })
}

/** Workspace package name -> source directory, excluding node_modules trees. */
function workspacePackages() {
  const packages = new Map()
  for (const area of ['packages', 'apps', 'vendor']) {
    const areaDir = join(REPO_ROOT, area)
    if (!existsSync(areaDir)) continue
    const entries = readdirSync(areaDir, { withFileTypes: true }).filter(entry => entry.isDirectory())
    const candidates = area === 'packages'
      ? entries.flatMap(group => readdirSync(join(areaDir, group.name), { withFileTypes: true })
        .filter(member => member.isDirectory())
        .map(member => join(areaDir, group.name, member.name)))
      : entries.map(entry => join(areaDir, entry.name))
    for (const dir of candidates) {
      const manifestPath = join(dir, 'package.json')
      if (!existsSync(manifestPath)) continue
      packages.set(JSON.parse(readFileSync(manifestPath, 'utf8')).name, dir)
    }
  }
  // The native workspace members are installed by the same root workspace.
  for (const dir of [join(REPO_ROOT, 'native', 'system'),
    ...readdirSync(join(REPO_ROOT, 'native', 'system', 'packages'), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => join(REPO_ROOT, 'native', 'system', 'packages', entry.name))]) {
    const manifestPath = join(dir, 'package.json')
    if (!existsSync(manifestPath)) continue
    packages.set(JSON.parse(readFileSync(manifestPath, 'utf8')).name, dir)
  }
  return packages
}

/**
 * Copy every @deepseek-ai package the deployed code imports but the deploy
 * graph omitted. Production runtime roots declare every local package
 * explicitly; deploy only follows declared dependencies and peers.
 */
function completeRuntimeRoot(root) {
  const modules = join(root, 'node_modules')
  const scope = join(modules, '@deepseek-ai')
  const installed = new Set(existsSync(scope) ? readdirSync(scope) : [])
  const imported = new Set()
  const pattern = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](@deepseek-ai\/[^'"/]+)(?:\/[^'"]*)?['"]/gu
  const walk = path => {
    for (const item of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, item.name)
      if (item.isDirectory()) { walk(full); continue }
      if (!/\.(?:js|mjs|cjs)$/u.test(item.name)) continue
      for (const match of readFileSync(full, 'utf8').matchAll(pattern)) imported.add(match[1].replace('@deepseek-ai/', ''))
    }
  }
  for (const entry of readdirSync(join(modules, '.pnpm'))) {
    const inner = join(modules, '.pnpm', entry, 'node_modules', '@deepseek-ai')
    if (!existsSync(inner)) continue
    for (const pkg of readdirSync(inner)) {
      const dir = join(inner, pkg)
      if (!statSync(dir).isDirectory()) continue
      for (const sub of ['lib', 'dist', 'src']) if (existsSync(join(dir, sub))) walk(join(dir, sub))
    }
  }
  const workspace = workspacePackages()
  let copied = 0
  for (const name of [...imported].filter(candidate => !installed.has(candidate)).sort()) {
    const from = workspace.get(`@deepseek-ai/${name}`)
    if (from === undefined) throw new Error(`runtime root package is not in the workspace: ${name}`)
    cpSync(from, join(scope, name), { recursive: true, filter: source => !source.includes('node_modules') })
    copied += 1
  }
  return copied
}

if (!existsSync(ENTRY)) {
  console.error(`engine-clean-startup: missing ${ENTRY}; run pnpm run build first`)
  process.exit(1)
}
const pnpm = PNPM_CANDIDATES.find(candidate => existsSync(candidate))
if (pnpm === undefined) {
  console.error('engine-clean-startup: no pnpm CLI found')
  process.exit(1)
}

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'delta-engine-clean-')))
try {
  console.log('engine-clean-startup: deploying the CLI closure outside the repository')
  run(process.execPath, [pnpm, '--filter', '@deepseek-ai/dsh', 'deploy', '--legacy', '--shamefully-hoist', root], REPO_ROOT)
  const completed = completeRuntimeRoot(root)
  console.log(`engine-clean-startup: runtime root completed with ${completed} local package(s)`)

  const cli = join(root, 'lib', 'bin.js')
  if (!existsSync(cli)) throw new Error('deployed CLI entry is missing')
  const version = run(process.execPath, [cli, '--version'], root).trim()
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (version !== manifest.version) throw new Error(`deployed CLI reports ${version}, expected ${manifest.version}`)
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
