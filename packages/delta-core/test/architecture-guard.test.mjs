import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  assert.match(desktopRuntime, /DELTA_WEB_PRODUCT_ENTRYPOINT/)
  assert.match(desktopRuntime, /--profile', 'web'/)
  assert.doesNotMatch(desktopRuntime, /--profile', 'acp'/)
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
