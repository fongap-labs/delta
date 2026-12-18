/**
 * Install, load, exercise, disable, and remove original registry plugin packages
 * through the built Delta profile runtime. Run `build:artifacts` first so the
 * Loader, plugin manager, HMR, and base profile all load the same built modules.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const INSTALL_ANCHOR = join(REPO_ROOT, 'apps', 'cli', 'package.json')
const PNPM_CLI = join(REPO_ROOT, 'apps', 'desktop', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
const PROFILE_NAME = 'native-plugin-acceptance'

const OFFICIAL = {
  name: '@deepseek-ai/dsh-subagent-claude-code',
  version: '0.2.3-alpha.2',
  tool: 'subagent_claude_code',
}
const THIRD_PARTY = {
  name: 'dsh-plugin-trim',
  version: '0.5.11',
  tool: 'trim_scan_plugins',
}

const {
  boot, createRuntimeResolution, getDshRuntimeVersion, initProfile, loadProfileDirectory,
  PluginPackages, readProfileManifest, readProfilePatches,
} = await import(pathToFileURL(join(REPO_ROOT, 'packages', 'boot', 'app-boot', 'lib', 'index.js')).href)
const PluginManager = (await import(pathToFileURL(join(REPO_ROOT, 'packages', 'boot', 'plugin-manager', 'lib', 'index.js')).href)).default

function toolNames(ctx) {
  return ctx.tools.schemas().map(schema => schema.name)
}

function loaderEntryState(ctx, id) {
  const entry = [...ctx.loader.entries()].find(candidate => candidate.options.id === id)
  return entry?.fiber?.state
}

function assertNoError(result, label) {
  const detail = JSON.stringify(result)
  assert.notEqual(result.application, 'failed', `${label} failed: ${detail}`)
}

async function main() {
  assert.equal(existsSync(INSTALL_ANCHOR), true, 'the built CLI package manifest is missing')
  assert.equal(existsSync(PNPM_CLI), true, 'the bundled pnpm CLI is missing')
  assert.equal(getDshRuntimeVersion(), OFFICIAL.version)

  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'delta-native-plugins-')))
  const previousDeltaHome = process.env.DELTA_HOME
  const previousDshHome = process.env.DSH_HOME
  process.env.DELTA_HOME = home
  process.env.DSH_HOME = home
  let owner
  const dispose = async () => {
    if (owner !== undefined) await owner.fiber.dispose()
    if (previousDeltaHome === undefined) delete process.env.DELTA_HOME
    else process.env.DELTA_HOME = previousDeltaHome
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    rmSync(home, { recursive: true, force: true })
  }

  try {
    const dir = join(home, 'profiles', PROFILE_NAME)
    initProfile(dir, ['@deepseek-ai/dsh-base'])
    writeFileSync(join(dir, 'cordis.yml'), '[]\n')
    const packageManager = {
      command: process.execPath,
      args: [PNPM_CLI],
      env: {
        pnpm_config_store_dir: join(home, 'pnpm-store'),
        pnpm_config_cache_dir: join(home, 'pnpm-cache'),
        pnpm_config_state_dir: join(home, 'pnpm-state'),
      },
    }
    const loaded = loadProfileDirectory(PROFILE_NAME, dir, INSTALL_ANCHOR)
    const profile = {
      name: PROFILE_NAME,
      packageManager,
      dir,
      patchPath: join(dir, 'cordis.patch.yml'),
      installAnchor: INSTALL_ANCHOR,
      cwd: home,
      home,
      startedBundles: loaded.layers.map(layer => layer.packageName),
      overlayPaths: [],
      telemetryDisabledEnv: undefined,
    }
    const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile: loaded, home })
    const ctx = await boot(PROFILE_NAME, join(dir, 'cordis.yml'), readProfilePatches(PROFILE_NAME, profile), async (host) => {
      owner = host
      host.provide('profileContext', profile)
      host.provide('appReady', { onReady: (listener) => { listener(); return () => {} } })
      await host.plugin(PluginPackages, { resolution })
    })
    const manager = ctx.pluginManager
    assert.ok(manager, 'the plugin manager service did not start')

    const installedVersions = new Map()
    for (const plugin of [OFFICIAL, THIRD_PARTY]) {
      const spec = `${plugin.name}@${plugin.version}`
      const inspected = await manager.inspect(spec)
      assert.equal(inspected.status, 'accepted', `inspect refused ${spec}: ${JSON.stringify(inspected)}`)
      assert.equal(inspected.name, plugin.name)
      assert.equal(inspected.version, plugin.version)
      assert.equal(inspected.bundle, true)

      const installed = await manager.installBundle(spec, { saveExact: true })
      assertNoError(installed, `install ${spec}`)
      assert.equal(installed.changed, true)
      assert.equal(installed.bundle, plugin.name)
      assert.equal(installed.version, plugin.version)

      const manifest = readProfileManifest(PROFILE_NAME, dir)
      assert.equal(manifest.dependencies?.[plugin.name], plugin.version)
      assert.ok(manifest.dsh?.profile?.bundles?.includes(plugin.name), `${plugin.name} was not selected as a profile bundle`)
      const listed = (await manager.listBundles()).find(bundle => bundle.name === plugin.name)
      assert.equal(listed?.enabled, true)
      assert.equal(listed?.installed, true)
      assert.equal(listed?.version, plugin.version)
      const plugins = await manager.listPlugins()
      assert.ok((listed?.rows.length ?? 0) > 0, `${plugin.name} contributed no profile rows`)
      for (const row of listed.rows) {
        assert.ok(row.entryId, `${plugin.name} row ${row.rowId} has no live entry`)
        const inventory = plugins.find(entry => entry.entryId === row.entryId)
        assert.equal(inventory?.fiberPhase, 'active',
          `${plugin.name} row ${row.rowId} is not active: ${JSON.stringify(inventory)}`)
      }
      assert.ok(toolNames(ctx).includes(plugin.tool), `${plugin.name} did not register ${plugin.tool}`)
      assert.equal(existsSync(join(dir, 'node_modules', plugin.name, 'package.json')), true)

      // The installed copy comes from the exact registry artifact, not a local link or rewritten fixture.
      const lock = readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8')
      const escaped = plugin.name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      const version = plugin.version.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      assert.match(lock, new RegExp(`${escaped}@${version}['"]?:`), `${plugin.name} is missing from the lockfile`)
      assert.match(lock, /integrity: sha512-/u)
      installedVersions.set(plugin.name, plugin.version)
    }

    assert.equal(loaderEntryState(ctx, 'tool-subagent-claude-code'), 2)
    assert.equal(loaderEntryState(ctx, 'dsh-plugin-trim'), 2)

    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'trim-scan-acceptance', name: THIRD_PARTY.tool, arguments: '{}' }],
    })
    assert.equal(batch.results.length, 1)
    const trimResult = batch.results[0]?.result
    assert.equal(trimResult?.isError, false, `trim_scan_plugins failed: ${JSON.stringify(trimResult)}`)
    assert.ok(JSON.stringify(trimResult).includes('dsh-plugin-trim'), 'trim_scan_plugins did not scan the installed bundle')

    // Disabling removes both plugin contributions without uninstalling the original packages.
    for (const plugin of [OFFICIAL, THIRD_PARTY]) {
      const disabled = await manager.setBundleEnabled(plugin.name, false)
      assertNoError(disabled, `disable ${plugin.name}`)
      assert.equal(disabled.changed, true)
      assert.equal(toolNames(ctx).includes(plugin.tool), false)
      assert.equal(readProfileManifest(PROFILE_NAME, dir).dependencies?.[plugin.name], installedVersions.get(plugin.name))
      const enabled = await manager.setBundleEnabled(plugin.name, true)
      assertNoError(enabled, `enable ${plugin.name}`)
      assert.equal(enabled.changed, true)
      assert.equal(toolNames(ctx).includes(plugin.tool), true)
    }

    // Removing the bundles deletes the dependencies and stops their runtime contributions.
    for (const plugin of [OFFICIAL, THIRD_PARTY]) {
      const removed = await manager.removeBundle(plugin.name)
      assertNoError(removed, `remove ${plugin.name}`)
      assert.equal(removed.changed, true)
      const manifest = readProfileManifest(PROFILE_NAME, dir)
      assert.equal(manifest.dependencies?.[plugin.name], undefined)
      assert.equal(manifest.dsh?.profile?.bundles?.includes(plugin.name) ?? false, false)
      assert.equal(toolNames(ctx).includes(plugin.tool), false)
    }

    process.stdout.write(`${JSON.stringify({
      status: 'passed',
      runtimeVersion: getDshRuntimeVersion(),
      packages: [OFFICIAL, THIRD_PARTY],
      verified: ['inspect', 'install', 'activate', 'tool-execution', 'disable', 'enable', 'remove'],
      registryArtifacts: 'pnpm-lock.yaml sha512 integrity verified',
      dshInstallationUsed: false,
    })}\n`)
  } finally {
    await dispose()
  }
}

await main()
