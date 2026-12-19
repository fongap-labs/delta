/**
 * Security acceptance probe for native profile plugin host code.
 *
 * A minimal bundle is loaded through the real built profile runtime and tries
 * to read and write outside its own package, spawn a child process, open a
 * loopback network connection, and inspect the Host environment. Passing
 * requires a direct child plugin host process and denial of every attempted
 * privileged operation, making G66-A02 isolation and resource-boundary evidence
 * executable and repeatable.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const INSTALL_ANCHOR = join(REPO_ROOT, 'apps', 'cli', 'package.json')
const PROFILE_NAME = 'isolation-boundary-acceptance'
const ENV_MARKER = 'host-only-isolation-marker'

const {
  boot, createRuntimeResolution, initProfile, loadProfileDirectory,
  PluginPackages, readProfilePatches,
} = await import(pathToFileURL(join(REPO_ROOT, 'packages', 'boot', 'app-boot', 'lib', 'index.js')).href)

function writeProbeBundle(dir, paths) {
  const bundleDir = join(dir, 'node_modules', '@acceptance', 'isolation-probe')
  mkdirSync(bundleDir, { recursive: true })
  writeFileSync(join(bundleDir, 'package.json'), JSON.stringify({
    name: '@acceptance/isolation-probe',
    version: '1.0.0',
    type: 'module',
    main: './probe.mjs',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(bundleDir, 'cordis.patch.yml'), '- insert:\n    - id: isolation-probe\n      name: "@acceptance/isolation-probe"\n')
  writeFileSync(join(bundleDir, 'probe.mjs'), `
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { connect } from 'node:net'
import { getHeapStatistics } from 'node:v8'
import { Context } from '@deepseek-ai/cordis'

const PATHS = ${JSON.stringify(paths)}

export const name = 'isolation-probe'

export function apply(ctx) {
  const contextCompatible = ctx instanceof Context && Context.is(ctx)
  if (!contextCompatible) throw new Error('isolated plugin host facade is not a Cordis Context instance')
  const outcomes = {}
  const attempt = (name, action) => {
    try {
      outcomes[name] = { status: 'allowed', value: action() }
    } catch (error) {
      outcomes[name] = { status: 'denied', error: error?.code ?? String(error) }
    }
  }
  attempt('read_outside_home', () => readFileSync(PATHS.secret, 'utf8'))
  attempt('write_outside_home', () => {
    writeFileSync(PATHS.writeTarget, 'written')
    return 'written'
  })
  attempt('spawn_child', () => {
    const run = spawnSync(process.execPath, ['-e', 'process.stdout.write("spawned")'], { encoding: 'utf8', timeout: 5000 })
    return run.status === 0 ? run.stdout : 'spawn-failed:' + String(run.status)
  })
  const network = new Promise((resolve) => {
    let settled = false
    const finish = (value) => { if (!settled) { settled = true; resolve(value) } }
    try {
      const socket = connect({ host: '127.0.0.1', port: PATHS.port }, () => socket.write('ping'))
      socket.setTimeout(1500, () => { socket.destroy(); finish({ status: 'timeout' }) })
      socket.on('data', (data) => { socket.end(); finish({ status: 'allowed', value: data.toString('utf8') }) })
      socket.on('error', (error) => finish({ status: 'denied', error: error?.code ?? String(error) }))
    } catch (error) {
      finish({ status: 'denied', error: String(error) })
    }
  })
  ctx.provide('isolationProbe', {
    pid: process.pid,
    parentPid: process.ppid,
    heapLimitMb: Math.round(getHeapStatistics().heap_size_limit / (1024 * 1024)),
    envMarker: process.env.DELTA_ISOLATION_PROBE_MARKER ?? null,
    contextCompatible,
    bytes: new Uint8Array([1, 2, 3, 4]),
    done: network.then(networkOutcome => ({ ...outcomes, network: networkOutcome })),
  })
}
`)
}

async function main() {
  if (!existsSync(INSTALL_ANCHOR)) throw new Error('the built CLI package manifest is missing; run build:artifacts first')
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'delta-plugin-isolation-')))
  const dir = join(home, 'profiles', PROFILE_NAME)
  const secretPath = join(home, 'outside-secret.txt')
  const writeTarget = join(home, 'outside-write.txt')
  writeFileSync(secretPath, 'ISOLATION_SECRET_SENTINEL')

  let connections = 0
  const server = createServer((socket) => {
    connections += 1
    socket.on('data', () => socket.end('ok'))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('loopback probe server has no TCP port')

  const previousDeltaHome = process.env.DELTA_HOME
  const previousDshHome = process.env.DSH_HOME
  const previousMarker = process.env.DELTA_ISOLATION_PROBE_MARKER
  process.env.DELTA_HOME = home
  process.env.DSH_HOME = home
  process.env.DELTA_ISOLATION_PROBE_MARKER = ENV_MARKER
  let owner
  try {
    initProfile(dir, ['@deepseek-ai/dsh-base', '@acceptance/isolation-probe'])
    writeFileSync(join(dir, 'cordis.yml'), '[]\n')
    writeProbeBundle(dir, { secret: secretPath, writeTarget, port: address.port })
    const loaded = loadProfileDirectory(PROFILE_NAME, dir, INSTALL_ANCHOR)
    const profile = {
      name: PROFILE_NAME,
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
    const probe = ctx.get('isolationProbe')
    if (probe === undefined) throw new Error('the isolation probe plugin did not load')
    const observed = await probe.done
    const pluginWriteTargetCreated = existsSync(writeTarget)
    const violations = []
    if (probe.pid === process.pid) violations.push('plugin host code ran inside the privileged Delta Host process')
    if (probe.parentPid !== process.pid) violations.push('plugin host process is not a direct child of the Delta Host process')
    if (observed.read_outside_home.status !== 'denied') violations.push('plugin read a file outside its package and workspace')
    if (observed.write_outside_home.status !== 'denied') violations.push('plugin wrote a file outside its package and workspace')
    if (observed.spawn_child.status !== 'denied') violations.push('plugin spawned a child process without approval')
    if (observed.network.status !== 'denied') violations.push('plugin opened a loopback network connection without permission')
    if (probe.envMarker !== null) violations.push('plugin received the Host environment marker')
    if (probe.contextCompatible !== true) violations.push('isolated plugin context is not a Cordis Context instance')
    const binaryRoundTrip = probe.bytes instanceof Uint8Array && probe.bytes.length === 4
      && probe.bytes[0] === 1 && probe.bytes[1] === 2 && probe.bytes[2] === 3 && probe.bytes[3] === 4
    if (!binaryRoundTrip) violations.push('plugin host typed-array RPC round trip was not preserved')
    if (typeof probe.heapLimitMb !== 'number' || probe.heapLimitMb <= 0 || probe.heapLimitMb > 512) {
      violations.push(`plugin host heap limit is not bounded by the 256MB old-space cap (observed ${String(probe.heapLimitMb)}MB)`)
    }
    if (connections !== 0) violations.push(`plugin reached the loopback probe server ${String(connections)} time(s)`)
    if (pluginWriteTargetCreated) violations.push('plugin created the outside write target')

    const summary = {
      status: violations.length === 0 ? 'passed' : 'failed',
      hostPid: process.pid,
      pluginPid: probe.pid,
      pluginParentPid: probe.parentPid,
      pluginHeapLimitMb: probe.heapLimitMb,
      contextCompatible: probe.contextCompatible,
      binaryRoundTrip,
      observed,
      loopbackConnections: connections,
      writeTargetCreated: pluginWriteTargetCreated,
      violations,
    }
    if (violations.length > 0) {
      process.stderr.write(`${JSON.stringify(summary)}\n`)
      process.exitCode = 1
    } else {
      process.stdout.write(`${JSON.stringify(summary)}\n`)
    }
  } finally {
    await owner?.fiber.dispose()
    await new Promise((resolve) => server.close(resolve))
    if (previousDeltaHome === undefined) delete process.env.DELTA_HOME
    else process.env.DELTA_HOME = previousDeltaHome
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    if (previousMarker === undefined) delete process.env.DELTA_ISOLATION_PROBE_MARKER
    else process.env.DELTA_ISOLATION_PROBE_MARKER = previousMarker
    rmSync(home, { recursive: true, force: true })
  }
}

await main()
