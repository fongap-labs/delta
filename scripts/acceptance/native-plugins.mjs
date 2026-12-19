/**
 * Install, load, exercise, disable, and remove original registry plugin packages
 * through the built Delta profile runtime, then verify or write the checked-in
 * native-plugin contract coverage matrix. Run `build:artifacts` first so the
 * Loader, plugin manager, HMR, and base profile load the same built modules.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const INSTALL_ANCHOR = join(REPO_ROOT, 'apps', 'cli', 'package.json')
const PNPM_CLI = join(REPO_ROOT, 'apps', 'desktop', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
const MATRIX_PATH = join(REPO_ROOT, 'docs', 'delta', 'DELTA_NATIVE_PLUGIN_MATRIX.json')
const PROFILE_NAME = 'native-plugin-acceptance'
const WRITE_MATRIX = process.argv.includes('--write-matrix')

const OFFICIAL = {
  source: 'official',
  name: '@deepseek-ai/dsh-subagent-claude-code',
  version: '0.2.3-alpha.2',
  tool: 'subagent_claude_code',
}
const THIRD_PARTY = {
  source: 'third-party',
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

function registryIntegrity(lock, name, version) {
  const key = `${name}@${version}`
  const lines = lock.split(/\r?\n/u)
  for (let index = 0; index < lines.length; index++) {
    const trimmed = lines[index].trim()
    if (trimmed !== `${key}:` && trimmed !== `'${key}':` && trimmed !== `"${key}":`) continue
    for (let next = index + 1; next < Math.min(index + 8, lines.length); next++) {
      const matched = lines[next].match(/resolution: \{integrity: (sha512-[^}]+)\}/u)
      if (matched !== null) return matched[1]
      if (/^ {2}\S/u.test(lines[next])) break
    }
  }
  throw new Error(`no registry integrity found for ${key}`)
}

function manifestSummary(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const peers = Object.entries(manifest.peerDependencies ?? {})
    .filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, range]) => ({ name, range }))
  return {
    bundle_patch: manifest.dsh?.bundle?.patch ?? null,
    client: manifest.dsh?.client === undefined
      ? null
      : { platform: manifest.dsh.client.platform ?? null, inject: manifest.dsh.client.inject ?? [] },
    engines_dsh: manifest.engines?.dsh ?? null,
    dsh_peer_constraints: peers,
  }
}

function buildMatrix(runtimeVersion, packages) {
  return {
    schema_version: 1,
    generator: 'scripts/acceptance/native-plugins.mjs --write-matrix',
    runtime_version: runtimeVersion,
    environment: {
      dsh_installed: false,
      profile: `isolated temporary profile booted from built repository with ${PROFILE_NAME}`,
    },
    representative_packages: packages,
    supported_and_verified: [
      'bundle manifest inspection and dsh.bundle.patch loading',
      'registry compatibility preflight and exact-version original package installation through bundled pnpm',
      'profile bundle selection and live activation through the shared plugin manager and HMR',
      'profile-local bundle host plugins execute in a direct child plugin host process with a sanitized environment; official and third-party packages use the same boundary',
      'host plugin row loading and tool schema registration across the isolated service bridge',
      'real tool execution for dsh-plugin-trim trim_scan_plugins through the tool runtime',
      'disable and enable without uninstalling the original package',
      'uninstall removes dependency, selection, live contribution, and registered tool',
      'registry lockfile sha512 integrity recorded for each representative package',
    ],
    not_verified: [
      'service-level automatic approval prompts for arbitrary plugin host RPC method calls: existing host services and approval APIs remain authoritative, while raw Node file write, child process, network, and host environment access are denied by the permission-model sandbox',
      'client UI extension loading and interaction for dsh.client packages: dsh-plugin-trim declares a web client, but this base-profile acceptance does not boot the Web client',
      'Skills, MCP, and Hooks registration: not exercised by these two representative packages',
      'plugin configuration updates, update/rollback, and crash recovery',
      'cross-platform verification outside win32-x64',
    ],
    contract_matrix: [
      { contract: 'manifest, discovery, and distribution format', status: 'verified', detail: 'both original registry packages inspected and installed without local edits' },
      { contract: 'bundle patch and profile composition', status: 'verified', detail: 'both packages selected, loaded, and contributed live Loader rows' },
      { contract: 'dsh.client UI extension', status: 'not_verified', detail: 'dsh-plugin-trim declares dsh.client; Web client is not booted by this acceptance' },
      { contract: 'tools', status: 'verified', detail: 'subagent_claude_code registered; trim_scan_plugins registered and executed through the host service bridge' },
      { contract: 'Skills, MCP, and Hooks', status: 'not_verified', detail: 'not exercised by the representative packages' },
      { contract: 'configuration, events, and state', status: 'partial', detail: 'profile dependency and bundle selection persisted; plugin-specific configuration changes are not exercised' },
      { contract: 'permissions and approval', status: 'partial', detail: 'existing host services and approval APIs mediate tool and plugin operations; raw host environment and file writes are denied, but arbitrary service calls do not raise new approval prompts' },
      { contract: 'sandbox, file, process, and network isolation', status: 'verified', detail: 'profile-local bundle host plugins run in a direct child process; the permission-model sandbox denies outside file reads/writes, child process spawn, and loopback network access, and hides Host environment markers (scripts/acceptance/native-plugin-isolation.mjs)' },
      { contract: 'resource limits and exception isolation', status: 'partial', detail: 'plugin host heap is capped at 256MB old space and startup/shutdown timeouts kill stuck hosts; disable and remove unregister tools; crash recovery is not exercised' },
      { contract: 'plugin dependencies and version constraints', status: 'verified', detail: 'engines.dsh and DSH peer constraints were accepted by preflight for both packages' },
      { contract: 'update and rollback', status: 'not_verified', detail: 'install, remove, disable, and enable are verified; upgrade and failed-upgrade restoration are not' },
      { contract: 'independent operation without DSH installation', status: 'verified', detail: 'built repository runtime and bundled pnpm ran with an isolated Delta home and no external DSH installation' },
    ],
  }
}

async function main() {
  assert.equal(existsSync(INSTALL_ANCHOR), true, 'the built CLI package manifest is missing')
  assert.equal(existsSync(PNPM_CLI), true, 'the bundled pnpm CLI is missing')
  const runtimeVersion = getDshRuntimeVersion()
  assert.equal(runtimeVersion, OFFICIAL.version)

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
    const matrixPackages = []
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
      const packageDir = join(dir, 'node_modules', plugin.name)
      assert.equal(existsSync(join(packageDir, 'package.json')), true)

      // The installed copy comes from the exact registry artifact, not a local link or rewritten fixture.
      const lock = readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8')
      const integrity = registryIntegrity(lock, plugin.name, plugin.version)
      assert.match(lock, /integrity: sha512-/u)
      installedVersions.set(plugin.name, plugin.version)
      matrixPackages.push({
        source: plugin.source,
        name: plugin.name,
        version: plugin.version,
        integrity,
        manifest: manifestSummary(packageDir),
        verified_tool: plugin.tool,
      })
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

    const matrix = buildMatrix(runtimeVersion, matrixPackages)
    if (WRITE_MATRIX) {
      writeFileSync(MATRIX_PATH, `${JSON.stringify(matrix, null, 2)}\n`, 'utf8')
    } else {
      assert.equal(existsSync(MATRIX_PATH), true, `missing contract coverage matrix: ${MATRIX_PATH}`)
      const recorded = JSON.parse(readFileSync(MATRIX_PATH, 'utf8'))
      assert.deepEqual(matrix, recorded, 'native plugin contract coverage matrix is stale; rerun with --write-matrix')
    }

    process.stdout.write(`${JSON.stringify({
      status: 'passed',
      runtimeVersion,
      packages: [OFFICIAL, THIRD_PARTY],
      verified: ['inspect', 'install', 'activate', 'tool-execution', 'disable', 'enable', 'remove'],
      registryArtifacts: 'pnpm-lock.yaml sha512 integrity verified',
      contractMatrix: WRITE_MATRIX ? 'written' : 'matches docs/delta/DELTA_NATIVE_PLUGIN_MATRIX.json',
      dshInstallationUsed: false,
    })}\n`)
  } finally {
    await dispose()
  }
}

await main()
