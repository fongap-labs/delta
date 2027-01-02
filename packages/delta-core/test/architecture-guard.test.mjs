import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
function read(relative) {
  return readFileSync(join(repoRoot, ...relative.split('/')), 'utf8')
}

test('product core and adapter stay free of platform I/O and engine imports', () => {
  const sources = [
    'packages/delta-core/src/index.mjs',
    'packages/delta-core/src/security.mjs',
    'packages/delta-adapter-dsh/src/index.mjs',
  ]
  for (const relative of sources) {
    const content = read(relative)
    assert.equal(/from ['"]node:(fs|child_process|http|net|electron)['"]/.test(content), false,
      `${relative} must stay free of platform I/O`)
    assert.equal(content.includes('@deepseek-ai/'), false, `${relative} must not import an engine package`)
  }
})

test('desktop does not start a parallel product runtime', () => {
  const main = read('apps/desktop/resources/app/electron-main.mjs')
  const desktopRuntime = read('apps/desktop/resources/app/desktop-runtime.mjs')
  assert.doesNotMatch(main, /ProductCore|createProductHost|DshAcpAdapter|delta:product-/)
  assert.doesNotMatch(desktopRuntime, /DELTA_WEB_PRODUCT_ENTRYPOINT|dshEntrypoint|delta-adapter-dsh|--profile/)
  const kernelProcess = read('packages/delta-adapter-dsh/src/process.mjs')
  assert.match(kernelProcess, /DELTA_WEB_PRODUCT_ENTRYPOINT/)
  assert.match(kernelProcess, /--profile', 'web'/)
  assert.doesNotMatch(kernelProcess, /--profile', 'acp'/)
})

test('the native Web compatibility surface is allowlisted behind ProductCore and one DSH adapter', () => {
  const core = read('packages/delta-core/src/index.mjs')
  const runtime = read('packages/delta-adapter-dsh/src/web-product-runtime.mjs')
  const patchGenerator = read('scripts/generate-web-session-patch.mjs')
  assert.match(core, /invokeWebSessionOperation/)
  assert.match(core, /WEB_SESSION_METHODS\.includes\(method\)/)
  assert.match(runtime, /new ProductCore\(\{ adapter: new DshWebKernelAdapter\(controller, \{ kernel \}\) \}\)/)
  assert.match(runtime, /createInProcessWebAcpAdapter/)
  assert.match(runtime, /DshWebAcpKernel/)
  assert.match(patchGenerator, /this\.ctx\.get\("deltaProductSessionOperations"\)/)
  assert.doesNotMatch(patchGenerator, /ctx\?\.\s*deltaProductSessionOperations/)
  assert.match(patchGenerator, /DELTA_DESKTOP_NATIVE === "1"/)
  assert.match(patchGenerator, /ProductCore session adapter is not configured/)
  assert.match(patchGenerator, /createDshWebProductRuntime/)
  assert.match(patchGenerator, /const CORE_SESSION_METHODS = Object\.freeze\(\[\.\.\.sessionMethods\]\)/)
  assert.doesNotMatch(patchGenerator, /const coreMethods =/)
  assert.doesNotMatch(runtime, /node:(child_process|http|net|electron)/)
  assert.doesNotMatch(read('packages/delta-adapter-dsh/src/web-acp-kernel.mjs'), /node:(child_process|http|net|electron)/)
})


test('kernel compilation is independent of desktop source and Electron', t => {
  const work = join(repoRoot, '.work')
  mkdirSync(work, { recursive: true })
  const root = mkdtempSync(join(work, 'kernel-only-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of ['package.json', 'tsconfig.product.json', 'tsconfig.kernel.json', 'scripts/product-types.mjs']) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    cpSync(join(repoRoot, file), join(root, file))
  }
  for (const name of ['delta-core', 'delta-runtime', 'delta-adapter-dsh']) {
    cpSync(join(repoRoot, 'packages', name, 'src'), join(root, 'packages', name, 'src'), { recursive: true })
  }
  symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(existsSync(join(root, 'apps')), false)
  assert.equal(existsSync(join(root, 'node_modules', 'electron')), false)
  const compile = () => spawnSync(process.execPath, [join(root, 'scripts/product-types.mjs'), '--write', 'kernel'], {
    cwd: root, encoding: 'utf8', timeout: 60_000, windowsHide: true,
  })
  const result = compile()
  assert.equal(result.status, 0, `${result.stdout ?? ''}${result.stderr ?? ''}`)
  assert.equal(existsSync(join(root, 'packages', 'delta-runtime', 'src', 'headless-product.mjs')), true)
  assert.equal(existsSync(join(root, 'apps')), false)

  writeFileSync(join(root, 'packages', 'delta-core', 'src', 'desktop-leak.mts'), "import { app } from 'electron'\nexport const invalidDesktopDependency = app\n")
  const leak = compile()
  assert.notEqual(leak.status, 0)
  assert.match(`${leak.stdout ?? ''}${leak.stderr ?? ''}`, /electron/)
})
