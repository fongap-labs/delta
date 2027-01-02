import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { linkSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createDshEnvironment, startDshKernel } from '../src/process.mjs'
import { startUiHost } from '../../delta-ui-host/src/index.mjs'
import { pruneKernelUi } from '../../../apps/desktop/scripts/prune-kernel-ui.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const candidate = process.env.DELTA_DSH_CANDIDATE_ROOT
function clone(source, target) {
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name), to = join(target, entry.name)
    if (entry.isDirectory()) clone(from, to)
    else if (entry.isFile() || entry.isSymbolicLink()) { try { linkSync(from, to) } catch { copyFileSync(from, to) } }
    else throw new Error('Unexpected runtime symlink')
  }
}
test('the real backend runs without bundled browser code and retains installed UI extensions', {
  skip: candidate ? false : 'Set DELTA_DSH_CANDIDATE_ROOT to the prepared runtime package', timeout: 90_000,
}, async t => {
  const root = mkdtempSync(join(repo, '.work/external-ui-native-'))
  let kernel
  let ui
  t.after(async () => {
    await ui?.stop()
    await kernel?.stop()
    rmSync(root, { recursive: true, force: true })
  })
  const runtime = join(root, 'kernel')
  clone(candidate, join(runtime, 'package'))
  clone(resolve(candidate, '../node_modules'), join(runtime, 'node_modules'))
  const removed = pruneKernelUi(runtime)
  assert.ok(removed.some(path => path.includes('dsh-web-frontend/dist')))
  assert.ok(removed.some(path => path.includes('dsh-client-ui-conversation/lib/client.js')))
  assert.ok(removed.some(path => path.includes('dsh-client-ui-primitives/lib/client.python.js')))
  const paths = { appRoot: join(repo, 'apps/desktop'), portable: false, productRoot: root, dataRoot: join(root, 'Data'), nodeExecutable: process.execPath, dshEntrypoint: join(runtime, 'package/lib/bin.js') }
  const env = createDshEnvironment(paths)
  for (const key of Object.keys(env)) if (/TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION|^(DEEPSEEK|OPENAI|ANTHROPIC|AI_GATEWAY|OPENCODE)_/i.test(key)) delete env[key]
  const plugin = join(paths.dataRoot, 'Home/plugins/ui-conformance')
  mkdirSync(plugin, { recursive: true })
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'delta-ui-conformance', version: '1.0.0', type: 'module', exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json', './assets/icon.svg': './icon.svg' }, dsh: { client: { platform: 'web', inject: [] } } }))
  writeFileSync(join(plugin, 'index.mjs'), 'export default function extension() {}\n')
  writeFileSync(join(plugin, 'client.js'), 'window.__ModuleLoader__.load({id:"delta-ui-conformance",factory:()=>({default(){}})});\n')
  writeFileSync(join(plugin, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  writeFileSync(join(paths.dataRoot, 'Home/cordis.patch.yml'), `- insert:\n    - id: ui-conformance\n      name: ${JSON.stringify(join(plugin, 'index.mjs'))}\n`)
  kernel = await startDshKernel(paths, { webStartupTimeoutMs: 45_000, maxWebStartupOutputBytes: 32_768 }, env)
  const login = await fetch(kernel.url, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
  const headers = { cookie, origin: kernel.origin }
  assert.equal((await fetch(`${kernel.origin}/delta/ui/bootstrap`)).status, 401)
  const response = await fetch(`${kernel.origin}/delta/ui/bootstrap`, { headers })
  assert.equal(response.status, 200)
  const bootstrap = await response.json()
  assert.equal(bootstrap.protocol, 'delta-web-v1')
  assert.ok(bootstrap.modules.length > 40)
  assert.equal(bootstrap.modules.some(module => 'url' in module || 'rev' in module), false)
  const extension = bootstrap.extensions.find(row => row.id === 'delta-ui-conformance')
  assert.ok(extension, 'Installed UI plugin must remain advertised')
  assert.equal(bootstrap.extensions.length, 1, 'Kernel must not advertise bundled UI assets')
  ui = await startUiHost({ assetsRoot: join(repo, '.work/ui'), kernel })
  assert.notEqual(ui.origin, kernel.origin)
  const page = await fetch(ui.origin, { headers: { cookie } })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /delta-ui-conformance/)
  const lock = JSON.parse(readFileSync(join(repo, 'apps/web/ui.lock.json'), 'utf8'))
  for (const pkg of lock.packages.filter(pkg => pkg.assets)) {
    for (const file of pkg.files.filter(file => file.path.startsWith(`${pkg.assets}/`))) {
      const name = file.path.slice(pkg.assets.length + 1).split('/').map(encodeURIComponent).join('/')
      const image = await fetch(`${ui.origin}/plugins/${pkg.name}/assets/${name}`)
      assert.equal(image.status, 200, `${pkg.name}/${file.path}`)
      assert.equal(createHash('sha256').update(Buffer.from(await image.arrayBuffer())).digest('hex'), file.sha256)
    }
  }
  const asset = await fetch(new URL(extension.url, `${ui.origin}/`), { headers: { cookie } })
  assert.equal(asset.status, 200)
  assert.match(await asset.text(), /delta-ui-conformance/)
  const icon = await fetch(`${ui.origin}/plugins/delta-ui-conformance/assets/icon.svg`, { headers: { cookie } })
  assert.equal(icon.status, 200)
  const hidden = await fetch(`${ui.origin}/plugins/delta-ui-conformance/assets/package.json`, { headers: { cookie } })
  assert.equal(hidden.status, 404)
  // The backend cannot substitute its executable bytes for the independently locked UI.
  assert.equal((await fetch(`${kernel.origin}/plugins/??@deepseek-ai/dsh-client-ui-conversation/client.js&rev=${extension.rev}`)).status, 404)
  assert.ok(readFileSync(join(candidate, '../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')).length > 0)
})

test('portable desktop composition launches separate UI and kernel artifacts without app/lib', {
  skip: candidate ? false : 'Set DELTA_DSH_CANDIDATE_ROOT to the prepared runtime package', timeout: 90_000,
}, async t => {
  const { existsSync } = await import('node:fs')
  const { spawnSync } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const { desktopAppFiles } = await import('../../../apps/desktop/scripts/release-contract.mjs')
  const root = mkdtempSync(join(repo, '.work/portable-ui-kernel-'))
  let endpoint
  t.after(async () => {
    await endpoint?.stop()
    rmSync(root, { recursive: true, force: true })
  })
  const app = join(root, 'App'), shell = join(app, 'resources/app'), kernelRoot = join(app, 'resources/dsh')
  mkdirSync(shell, { recursive: true }); mkdirSync(join(app, 'runtime'), { recursive: true })
  clone(candidate, kernelRoot)
  clone(resolve(candidate, '../node_modules'), join(kernelRoot, 'node_modules'))
  pruneKernelUi(kernelRoot)
  clone(join(repo, '.work/ui'), join(app, 'resources/ui'))
  for (const name of ['delta-core', 'delta-runtime', 'delta-adapter-dsh']) {
    const target = join(kernelRoot, 'product', name, 'src')
    mkdirSync(target, { recursive: true })
    for (const file of readdirSync(join(repo, 'packages', name, 'src')).filter(file => file.endsWith('.mjs'))) copyFileSync(join(repo, 'packages', name, 'src', file), join(target, file))
    copyFileSync(join(repo, 'packages', name, 'package.json'), join(target, '../package.json'))
  }
  for (const file of desktopAppFiles) copyFileSync(file === 'host-contract.mjs' ? join(repo, 'packages/delta-core/src/web-contract.mjs') : join(repo, 'apps/desktop/resources/app', file), join(shell, file))
  copyFileSync(process.execPath, join(app, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'))
  writeFileSync(join(app, 'resources/app.asar'), '')
  writeFileSync(join(shell, 'package.json'), JSON.stringify({ type: 'module', version: '0.0.0-test' }))
  const cli = spawnSync(process.execPath, [join(shell, 'main.mjs'), '--version'], { encoding: 'utf8', windowsHide: true })
  assert.equal(cli.status, 0, cli.stderr)
  assert.equal(cli.stdout.trim(), 'Delta 0.0.0-test')
  const { resolveDesktopPaths } = await import(pathToFileURL(join(shell, 'desktop-runtime.mjs')))
  const { startApplication } = await import(pathToFileURL(join(shell, 'application-runtime.mjs')))
  const paths = resolveDesktopPaths(shell)
  assert.equal(paths.portable, true)
  assert.equal(existsSync(join(shell, 'lib')), false)
  endpoint = await startApplication(paths, { webStartupTimeoutMs: 45_000, maxWebStartupOutputBytes: 32_768 }, process.env)
  const login = await fetch(endpoint.url, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
  const page = await fetch(endpoint.origin, { headers: { cookie } })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Delta/)
  const css = await fetch(`${endpoint.origin}/workspace.css`)
  assert.equal(css.status, 200)
  await Promise.all([endpoint.stop(), endpoint.stop()])
  await endpoint.closed
})
