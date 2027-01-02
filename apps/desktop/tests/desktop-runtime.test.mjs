import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createDesktopSession, resolveDesktopPaths } from '../resources/app/desktop-runtime.mjs'
import { resolveKernelPaths } from '../resources/app/application-runtime.mjs'
import {
  createDshEnvironment as createRuntimeEnvironment,
  parseKernelReadyUrl as parseDshWebUrl,
  readDshRuntimeVersion as readRuntimeVersion,
  startDshKernel as startDshWeb,
} from '../../../packages/delta-adapter-dsh/src/process.mjs'


const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = join(desktopRoot, 'tests', 'fixtures', 'runtime-version.mjs')
const workRoot = resolve(desktopRoot, '..', '..', '.work')
mkdirSync(workRoot, { recursive: true })

function testPaths(testRoot, environment = {}) {
  const appResources = join(testRoot, 'Delta', 'App', 'resources', 'app')
  const paths = resolveDesktopPaths(appResources, {
    ...environment,
    DELTA_PORTABLE_ROOT: join(testRoot, 'Delta'),
    DELTA_DSH_ENTRYPOINT: fixture,
    DELTA_NODE_EXECUTABLE: process.execPath,
  }, 'win32')
  mkdirSync(paths.productRoot, { recursive: true })
  return { ...paths, ...resolveKernelPaths(paths, { DELTA_DSH_ENTRYPOINT: fixture }) }
}

test('one desktop session owns startup, endpoint validation and shutdown', async t => {
  const root = mkdtempSync(join(workRoot, 'desktop-session-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paths = testPaths(root)
  const origin = 'http://127.0.0.1:4321'
  let launches = 0
  let stops = 0
  const launch = async () => {
    launches++
    return { origin, url: `${origin}/`, closed: Promise.resolve(), stop: () => { stops++ } }
  }
  const session = createDesktopSession(paths, {}, launch)
  const [first, second] = await Promise.all([session.start(), session.start()])
  assert.equal(first, second)
  assert.equal(launches, 1)
  await Promise.all([session.stop(), session.stop()])
  assert.equal(stops, 1)
  await assert.rejects(session.start(), /stopped/)
  const invalid = createDesktopSession(paths, {}, async () => ({ ...await launch(), origin: 'https://example.invalid' }))
  await assert.rejects(invalid.start(), /unavailable/)
  assert.equal(stops, 2)
  const pending = createDesktopSession(paths, {}, launch)
  const opening = pending.start()
  await Promise.all([assert.rejects(opening, /unavailable/), pending.stop()])
  assert.equal(stops, 3)
})

test('desktop paths keep platform runtimes and portable data in separate roots', t => {
  const root = mkdtempSync(join(workRoot, 'desktop-paths-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const applicationResources = join(root, 'Delta', 'App', 'resources', 'app')
  const productRoot = join(root, 'Delta')
  const windows = resolveDesktopPaths(applicationResources, { DELTA_PORTABLE_ROOT: productRoot }, 'win32')
  const macOS = resolveDesktopPaths(applicationResources, { DELTA_PORTABLE_ROOT: productRoot }, 'darwin')
  const linux = resolveDesktopPaths(applicationResources, { DELTA_PORTABLE_ROOT: productRoot }, 'linux')

  assert.match(windows.nodeExecutable, /node\.exe$/i)
  assert.match(macOS.nodeExecutable, /[\\/]node$/)
  assert.match(linux.nodeExecutable, /[\\/]node$/)
  assert.match(windows.electronExecutable, /electron\.exe$/i)
  assert.match(macOS.electronExecutable, /Electron\.app[\\/]Contents[\\/]MacOS[\\/]Electron$/)
  assert.match(linux.electronExecutable, /[\\/]electron$/)
  assert.equal(windows.dataRoot, join(productRoot, 'Data'))
})

test('packaged instances ignore inherited data and executable overrides', t => {
  const root = mkdtempSync(join(workRoot, 'portable-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const inherited = Object.fromEntries(['DELTA_PORTABLE_ROOT', 'DELTA_HOME', 'DSH_HOME', 'DSH_DESKTOP_USER_DATA_DIR',
    'Temp', 'TMP', 'TMPDIR', 'DELTA_NODE_EXECUTABLE', 'DELTA_DSH_ENTRYPOINT', 'DELTA_WEB_PRODUCT_ENTRYPOINT', 'DELTA_DESKTOP_NATIVE']
    .map(key => [key, root]))
  for (const name of ['first', 'second']) {
    const app = join(root, name, 'App')
    const data = join(root, name, 'Data')
    mkdirSync(join(app, 'resources'), { recursive: true })
    writeFileSync(join(app, 'resources', 'app.asar'), '')
    const generic = resolveDesktopPaths(join(app, 'resources', 'app'), inherited, 'win32')
    const paths = { ...generic, ...resolveKernelPaths(generic, inherited) }
    const env = createRuntimeEnvironment(paths, inherited)
    assert.equal(paths.nodeExecutable, join(app, 'runtime', 'node.exe'))
    assert.equal(paths.dshEntrypoint, join(app, 'resources', 'dsh', 'lib', 'bin.js'))
    assert.equal(env.DELTA_HOME, join(data, 'Home'))
    assert.equal(env.DSH_HOME, env.DELTA_HOME)
    assert.equal(env.DSH_DESKTOP_USER_DATA_DIR, join(data, 'UserData'))
    assert.equal(env.DELTA_DESKTOP_NATIVE, '1')
    assert.equal(env.DELTA_WEB_PRODUCT_ENTRYPOINT,
      join(app, 'resources', 'dsh', 'product', 'delta-adapter-dsh', 'src', 'web-product-runtime.mjs'))
    assert.equal(env.Temp, undefined)
    for (const key of ['TEMP', 'TMP', 'TMPDIR']) assert.equal(env[key], join(data, 'Temp'))
  }
})

test('development environment creates local data directories and preserves explicit settings', t => {
  const root = mkdtempSync(join(workRoot, 'desktop-data-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paths = testPaths(root)
  const environment = createRuntimeEnvironment(paths, {
    PATH: process.env.PATH,
    DELTA_HOME: join(root, 'custom-home'),
  })

  assert.equal(environment.DELTA_HOME, join(root, 'custom-home'))
  assert.equal(environment.DSH_HOME, join(paths.dataRoot, 'Home'))
  assert.equal(environment.DELTA_DESKTOP_NATIVE, '1')
  assert.equal(environment.DELTA_WEB_PRODUCT_ENTRYPOINT,
    fileURLToPath(new URL('../../../packages/delta-adapter-dsh/src/web-product-runtime.mjs', import.meta.url)))
  assert.equal(statSync(join(paths.dataRoot, 'UserData')).isDirectory(), true)
  assert.equal(environment.PATH, process.env.PATH)
})

test('runtime version check returns actual child output and rejects failed or timed-out runs', async t => {
  const root = mkdtempSync(join(workRoot, 'desktop-runtime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paths = testPaths(root)
  const configuration = { checkTimeoutMs: 2000, maxVersionOutputBytes: 128 }

  assert.equal(await readRuntimeVersion(paths, configuration), 'DSH 0.4.0-rc.1')
  await assert.rejects(
    readRuntimeVersion(paths, configuration, { ...process.env, DELTA_TEST_RUNTIME_FAILURE: '1' }),
    /version check failed/,
  )
  await assert.rejects(
    readRuntimeVersion(
      paths,
      { checkTimeoutMs: 100, maxVersionOutputBytes: 128 },
      { ...process.env, DELTA_TEST_RUNTIME_DELAY_MS: '1000' },
    ),
    /timed out/,
  )
})

test('DSH web address accepts only loopback HTTP origins with an explicit valid port and root path', () => {
  assert.deepEqual(
    parseDshWebUrl('delta kernel: http://127.0.0.1:4321/?token=secret'),
    { url: 'http://127.0.0.1:4321/?token=secret', origin: 'http://127.0.0.1:4321' },
  )
  for (const address of [
    'delta kernel: https://127.0.0.1:4321/',
    'delta kernel: http://localhost:4321/',
    'delta kernel: http://127.0.0.2:4321/',
    'delta kernel: http://127.0.0.1/',
    'delta kernel: http://127.0.0.1:0/',
    'delta kernel: http://127.0.0.1:65536/',
    'delta kernel: http://127.0.0.1:4321/app',
    'delta kernel: http://user@127.0.0.1:4321/',
  ]) assert.equal(parseDshWebUrl(address), undefined, address)
})

test('DSH web startup resolves without exposing query tokens and stops on invalid, timeout, or early exit', async t => {
  const root = mkdtempSync(join(workRoot, 'desktop-web-'))
  const webArgs = ['--profile', 'web', '--patch', join(root, 'Delta', 'Data', 'Runtime', 'desktop-defaults.patch.yml'), '--no-open', '--host', '127.0.0.1', '--port', '0']
  let running
  t.after(async () => {
    await running?.stop()
    rmSync(root, { recursive: true, force: true })
  })
  const paths = { ...testPaths(root), dshEntrypoint: join(desktopRoot, 'tests', 'fixtures', 'runtime-web.mjs') }
  const configuration = { webStartupTimeoutMs: 2000, maxWebStartupOutputBytes: 512 }
  const childEnvironment = (pidFile, extra = {}) => ({
    ...process.env,
    DELTA_TEST_WEB_EXPECTED_ARGS: JSON.stringify(webArgs),
    DELTA_TEST_WEB_PID_FILE: pidFile,
    DELTA_TEST_WEB_INTERVAL_MS: '1000',
    ...extra,
  })
  const activePidFile = join(root, 'active.pid')
  running = await startDshWeb(paths, configuration, childEnvironment(activePidFile))
  const overlay = readFileSync(join(root, 'Delta', 'Data', 'Runtime', 'desktop-defaults.patch.yml'), 'utf8')
  assert.ok(overlay.includes('workspace-controller'))
  assert.ok(overlay.includes(JSON.stringify(join(root, 'Delta', 'Data', 'Workspaces'))))
  const activePid = Number(readFileSync(activePidFile, 'utf8'))
  assert.equal(running.url, 'http://127.0.0.1:4321/?token=secret')
  assert.equal(running.origin, 'http://127.0.0.1:4321')
  await running.stop()
  running = undefined
  await assertProcessExited(activePid)

  const invalidPidFile = join(root, 'invalid.pid')
  await assert.rejects(
    startDshWeb(paths, configuration, childEnvironment(invalidPidFile, { DELTA_TEST_WEB_MODE: 'invalid' })),
    /invalid web address/,
  )
  await assertProcessExited(Number(readFileSync(invalidPidFile, 'utf8')))

  const timeoutPidFile = join(root, 'timeout.pid')
  await assert.rejects(startDshWeb(paths, {
    ...configuration,
    // Leave enough time for the fixture process to record its PID even on a
    // loaded runner; the delayed readiness must still exceed the test timeout.
    webStartupTimeoutMs: 1000,
  }, childEnvironment(timeoutPidFile, {
    DELTA_TEST_WEB_MODE: 'delay',
    DELTA_TEST_WEB_DELAY_MS: '10000',
  })), /timed out/)
  await assertProcessExited(Number(readFileSync(timeoutPidFile, 'utf8')))

  const earlyExitPidFile = join(root, 'early-exit.pid')
  await assert.rejects(
    startDshWeb(paths, configuration, childEnvironment(earlyExitPidFile, { DELTA_TEST_WEB_MODE: 'exit' })),
    /exited before becoming ready/,
  )
  await assertProcessExited(Number(readFileSync(earlyExitPidFile, 'utf8')))
})

test('electron entry keeps a sandboxed renderer and narrow IPC surface', () => {
  const main = readDesktopFile('resources/app/electron-main.mjs')
  const preload = readDesktopFile('resources/app/preload.cjs')

  assert.match(main, /contextIsolation:\s*true/)
  assert.match(main, /nodeIntegration:\s*false/)
  assert.match(main, /sandbox:\s*true/)
  assert.match(main, /setWindowOpenHandler/)
  assert.match(main, /loadURL\(entryUrl\)/)
  assert.doesNotMatch(main + preload, /ui-dist|product-host|productHost|deltaProduct|DELTA_PRODUCT_UI|loadFile\(/)
  assert.equal(main.match(/new BrowserWindow\(/g)?.length, 1)
  assert.match(main, /new URL\(url\)\.origin !== allowedOrigin/)
  assert.match(main, /createDesktopSession/)
  assert.doesNotMatch(main, /startDshWeb|\.child\b|dshEntrypoint/)
  assert.match(main, /delta:runtime-version/)
  assert.match(main, /delta:open-data-directory/)
  assert.match(preload, /contextBridge\.exposeInMainWorld/)
  assert.equal((preload.match(/ipcRenderer\.invoke\(/g) ?? []).length, 4)
  for (const channel of [
    'delta:runtime-version', 'delta:open-data-directory', 'delta:shortcut-read', 'delta:shortcut-write',
  ]) {
    assert.ok(preload.includes(`'${channel}'`), `preload is missing channel ${channel}`)
    assert.ok(main.includes(`'${channel}'`), `main is missing channel ${channel}`)
  }
  assert.equal(preload.includes('Storage.prototype'), false)
  assert.match(main, /desktop-shortcuts\.json/)
  assert.match(main, /SHORTCUT_CONFIG_MAX_BYTES/)
  assert.match(main, /isTrustedShortcutSender/)
  assert.match(main, /rmSync\(temporary, \{ force: true \}\)/)
})

function readDesktopFile(relativePath) {
  return readFileSync(join(desktopRoot, relativePath), 'utf8')
}

async function assertProcessExited(pid) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') return
      throw error
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 10))
  }
  assert.fail(`Fixture process ${pid} is still running.`)
}

// The sandbox preload is a classic script, not an exports-dependent CommonJS module.
// Exercise its bridge with only the globals needed for a non-top-level frame.
test('generated sandbox preload exposes only the four product IPC operations without exports', async () => {
  const source = readFileSync(new URL('../resources/app/preload.cjs', import.meta.url), 'utf8')
  let bridge
  const calls = []
  const window = { top: {} }
  runInNewContext(source, {
    require(specifier) {
      assert.equal(specifier, 'electron')
      return {
        contextBridge: { exposeInMainWorld(key, api) {
          assert.equal(key, 'deltaDesktop')
          bridge = api
        } },
        ipcRenderer: { async invoke(...args) {
          calls.push(args)
          return true
        } },
      }
    },
    window,
    location: { hostname: '127.0.0.1' },
  })
  assert.equal(Object.isFrozen(bridge), true)
  assert.deepEqual(Object.keys(bridge).sort(), [
    'checkRuntimeVersion', 'openDataDirectory', 'readShortcutConfig', 'writeShortcutConfig',
  ])
  await bridge.checkRuntimeVersion()
  await bridge.openDataDirectory()
  await bridge.readShortcutConfig()
  await bridge.writeShortcutConfig('{"version":1}')
  assert.deepEqual(calls, [
    ['delta:runtime-version'], ['delta:open-data-directory'],
    ['delta:shortcut-read'], ['delta:shortcut-write', '{"version":1}'],
  ])
})
