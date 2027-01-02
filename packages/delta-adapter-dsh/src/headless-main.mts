import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DshAcpAdapter } from './index.mjs'
import { createDshEnvironment } from './process.mjs'
import type { DshRuntimePaths } from './process.mjs'
import { startHeadlessProduct } from '../../delta-runtime/src/headless-product.mjs'

export async function runHeadless(paths: DshRuntimePaths) {
  const product = await startHeadlessProduct({ adapter: new DshAcpAdapter({
    command: paths.nodeExecutable, args: [paths.dshEntrypoint, '--profile', 'acp'],
    cwd: paths.productRoot, env: createDshEnvironment(paths), requestTimeoutMs: 30_000,
  }) })
  const shutdown = () => { void product.stop() }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  try {
    const exit = await product.closed as { code?: number | null } | undefined
    return exit?.code ?? 0
  } finally {
    process.removeListener('SIGINT', shutdown)
    process.removeListener('SIGTERM', shutdown)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
  const productRoot = resolve(process.env.DELTA_PORTABLE_ROOT || root)
  process.exitCode = await runHeadless({ appRoot: root, portable: false, productRoot,
    dataRoot: resolve(productRoot, 'Data'), nodeExecutable: process.execPath,
    dshEntrypoint: resolve(process.env.DELTA_DSH_ENTRYPOINT || resolve(root, '.work/dsh-runtime/package/lib/bin.js')),
  })
}
