/**
 * Shared clean-room preparation for engine acceptances.
 *
 * Deploys the CLI runtime closure outside the repository with pnpm and
 * completes the deployed runtime root with the local packages the deploy graph
 * leaves out (the explicit root dependency list prepare-dsh builds for the
 * production runtime). The repository, its vendor tree and its node_modules
 * are never on the runtime module resolution path.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const TRANSIENT_DEPLOY_ERROR = /\b(?:EPERM|EBUSY)\b/u
const DEPLOY_ATTEMPTS = 3

export function withTransientDeployRetry(operation, attempts = DEPLOY_ATTEMPTS) {
  assert.ok(Number.isInteger(attempts) && attempts > 0, 'deploy retry attempts must be a positive integer')
  for (let index = 1; index <= attempts; index += 1) {
    try {
      return operation(index)
    } catch (error) {
      if (!TRANSIENT_DEPLOY_ERROR.test(String(error)) || index === attempts) throw error
    }
  }
  throw new Error('deploy retry exhausted')
}

const PNPM_CANDIDATES = [
  join(REPO_ROOT, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  join(REPO_ROOT, 'apps', 'desktop', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
]

/** Run one command and return its trimmed stdout. */
export function run(command, args, cwd, env = {}) {
  return execFileSync(command, args, {
    cwd, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true, timeout: 10 * 60 * 1000,
  })
}

/** Workspace package name -> source directory. */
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
 * @param root - deployed runtime directory
 * @returns number of copied packages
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
  for (const pkg of installed) {
    const dir = join(scope, pkg)
    if (!statSync(dir).isDirectory()) continue
    for (const sub of ['lib', 'dist', 'src']) if (existsSync(join(dir, sub))) walk(join(dir, sub))
  }
  const virtualStore = join(modules, '.pnpm')
  if (existsSync(virtualStore)) {
    for (const entry of readdirSync(virtualStore)) {
      const inner = join(virtualStore, entry, 'node_modules', '@deepseek-ai')
      if (!existsSync(inner)) continue
      for (const pkg of readdirSync(inner)) {
        const dir = join(inner, pkg)
        if (!statSync(dir).isDirectory()) continue
        for (const sub of ['lib', 'dist', 'src']) if (existsSync(join(dir, sub))) walk(join(dir, sub))
      }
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

/**
 * Prepare one clean engine directory outside the repository.
 * @returns the absolute clean directory; the caller removes it
 */
export function prepareCleanEngine() {
  const entry = join(REPO_ROOT, 'apps', 'cli', 'lib', 'bin.js')
  if (!existsSync(entry)) throw new Error(`missing ${entry}; run pnpm run build first`)
  const pnpm = PNPM_CANDIDATES.find(candidate => existsSync(candidate))
  if (pnpm === undefined) throw new Error('no pnpm CLI found')
  return withTransientDeployRetry(() => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'delta-engine-clean-')))
    try {
      // Hoisted linker avoids Windows symlink EPERM/EBUSY races in temporary deploy roots.
      run(process.execPath, [pnpm, '--filter', '@deepseek-ai/dsh', 'deploy', '--shamefully-hoist', '--config.node-linker=hoisted', root], REPO_ROOT)
      const completed = completeRuntimeRoot(root)
      console.log(`engine-clean-room: runtime root completed with ${completed} local package(s)`)
      return root
    } catch (error) {
      try { rmSync(root, { recursive: true, force: true }) } catch (cleanupError) { void cleanupError }
      throw error
    }
  })
}
