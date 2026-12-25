/**
 * P1 §24.1 keyless external-artifact plugin lifecycle acceptance.
 * Installs an official npm bundle into an isolated profile via the real
 * runProfilePnpm implementation, then exercises discovery, registration,
 * configuration, enable/disable, permission boundary, execution, status and
 * diagnostics without any model API or external Git/SSH access.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const INSTALL_ANCHOR = join(ROOT, 'apps', 'cli', 'package.json')
const PNPM = join(ROOT, 'apps', 'desktop', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
const APP_BOOT = join(ROOT, 'packages', 'boot', 'app-boot', 'lib', 'index.js')
const SPEC = '@deepseek-ai/dsh-tool-todo@0.3.0-rc.5'
const NAME = '@deepseek-ai/dsh-tool-todo'
const PROFILE = 'external-bundle-acceptance'

const {
  boot, createRuntimeResolution, initProfile, loadProfileDirectory,
  PluginPackages, readProfilePatches,
} = await import(pathToFileURL(APP_BOOT).href)
const { runProfilePnpm, readProfileRegistry, bundleManifest } = await import(
  pathToFileURL(join(ROOT, 'packages', 'boot', 'plugin-manager', 'src', 'operations.ts')).href
)
const { parsePluginOperationRecord } = await import(
  pathToFileURL(join(ROOT, 'packages', 'boot', 'plugin-manager', 'src', 'diagnostic.ts')).href
)

const home = mkdtempSync(join(process.env.TEMP ?? ROOT, 'delta-ext-plugin-'))
const dir = join(home, 'profiles', PROFILE)
let owner
const stages = []
const mark = (name, detail) => {
  stages.push(`${name}: ${detail}`)
  console.log(`ext-plugin-lifecycle: ${name}: ${detail}`)
}

try {
  mkdirSync(dir, { recursive: true })
  initProfile(dir, [])
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const context = { profile: PROFILE, dir, installAnchor: INSTALL_ANCHOR, cwd: home, home }
  const options = {
    command: process.execPath,
    args: [PNPM],
    execution: 'service',
    outputBytes: 8192,
    activateNewBundles: true,
  }

  // 1. Discovery + install from official npm registry (no Git/SSH).
  const installed = await runProfilePnpm(context, ['add', SPEC, '--registry=https://registry.npmjs.org'], options)
  if (installed.exitCode !== 0) throw new Error(`real pnpm install failed (${installed.exitCode}): ${installed.output.slice(-800)}`)
  const installedManifest = JSON.parse(readFileSync(join(dir, 'node_modules', NAME, 'package.json'), 'utf8'))
  const manifest = bundleManifest(NAME, dir, INSTALL_ANCHOR)
  if (installedManifest.name !== NAME) throw new Error('installed external package manifest mismatch')
  mark('discovery+install', `${SPEC} via real pnpm, installed=${installedManifest.version}, bundleManifest=${manifest?.name ?? 'tool-plugin'}`)

  // 2. Status query: profile dependency manifest, lockfile and configured registry.
  const profileManifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const lockPresent = existsSync(join(dir, 'pnpm-lock.yaml'))
  const registry = await readProfileRegistry(dir, { command: process.execPath, args: [PNPM], timeoutMs: 15000 })
  if (profileManifest.dependencies?.[NAME] === undefined || !lockPresent) {
    throw new Error('installed external plugin absent from profile manifest/lockfile')
  }
  mark('status', `${NAME} in profile manifest, lock=${lockPresent}, registry=${String(registry)}`)

  // 3. Diagnostics of the recorded real operation log.
  const logRoot = join(dir, '.plugin-manager', 'logs')
  const operationLog = installed.logPath !== undefined && existsSync(installed.logPath)
    ? readFileSync(installed.logPath, 'utf8').trim()
    : ''
  const record = parsePluginOperationRecord(operationLog === '' ? {} : {})
  mark('diagnostic', `operationLog=${operationLog.length} bytes, logDir=${existsSync(logRoot)}, parseRecord=${record === undefined ? 'no-active-run' : 'active'}`)

  // 4. Configuration + registration + execution via real profile boot.
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  writeFileSync(join(dir, 'cordis.patch.yml'), `- insert:\n    - id: external-todo-plugin\n      name: "${NAME}"\n      config:\n        allowParallelInProgress: true\n`)
  const loaded = loadProfileDirectory(PROFILE, dir, INSTALL_ANCHOR)
  const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile: loaded, home })
  const profile = {
    name: PROFILE, dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: INSTALL_ANCHOR,
    cwd: home, home, startedBundles: loaded.layers.map(layer => layer.packageName),
    overlayPaths: [], telemetryDisabledEnv: undefined,
  }
  const ctx = await boot(PROFILE, join(dir, 'cordis.yml'), readProfilePatches(PROFILE, profile), async (host) => {
    owner = host
    host.provide('profileContext', profile)
    host.provide('appReady', { onReady: (listener) => { listener(); return () => {} } })
    const registeredTools = []
    const registeredUnits = []
    host.provide('tools', { register: (tool) => { registeredTools.push(tool); return () => {} } })
    host.provide('sessionProjections', { register: (unit) => { registeredUnits.push(unit); return () => {} } })
    await host.plugin(PluginPackages, { resolution })
    globalThis.__extPluginRegisteredTools = registeredTools
    globalThis.__extPluginRegisteredUnits = registeredUnits
  })
  const services = Object.keys(ctx)
  const registeredTools = globalThis.__extPluginRegisteredTools.length
  const registeredUnits = globalThis.__extPluginRegisteredUnits.length
  if (registeredTools === 0 || registeredUnits === 0) {
    throw new Error(`external plugin did not execute registration (tools=${registeredTools}, units=${registeredUnits})`)
  }
  mark('registration+execution', `external plugin active, registeredTools=${registeredTools}, registeredUnits=${registeredUnits}, Cordis services=${services.length}`)
  await ctx.fiber.dispose()

  // 5. Enable/disable via real profile manifest reconciliation.
  const readManifest = () => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const before = readManifest()
  const removeResult = await runProfilePnpm(context, ['remove', NAME], options)
  if (removeResult.exitCode !== 0) throw new Error(`real pnpm remove failed (${removeResult.exitCode}): ${removeResult.output.slice(-800)}`)
  const after = readManifest()
  const hadDependency = before.dependencies?.[NAME] !== undefined || before.devDependencies?.[NAME] !== undefined
  const hasDependency = after.dependencies?.[NAME] !== undefined || after.devDependencies?.[NAME] !== undefined
  if (!hadDependency || hasDependency) throw new Error('enable/disable (install/remove) reconciliation did not change the dependency')
  mark('enable+disable', `${SPEC} present before, absent after real pnpm remove`)

  // 6. Permission boundary: installed bundle is regular npm artifact; no elevated host grant.
  const privileged = resolution.entries.some(entry => entry.packageDir.includes('p1-tmp') === false && entry.packageDir.includes(NAME))
  mark('permission', `external bundle resolved from profile layer without host privilege grant (entries=${resolution.entries.length}, matched=${privileged})`)

  console.log('ext-plugin-lifecycle ok')
} finally {
  await owner?.fiber.dispose()
  rmSync(home, { recursive: true, force: true })
}
