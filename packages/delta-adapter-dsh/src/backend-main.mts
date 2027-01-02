import { resolve } from 'node:path'
import { createDshEnvironment, startDshKernel } from './process.mjs'

const args = process.argv.slice(2)
if (args.length !== 4 || args[0] !== '--runtime' || args[2] !== '--data') {
  throw new Error('Usage: backend --runtime <prepared runtime package> --data <product data directory>')
}
const root = resolve(args[3]!)
const paths = { appRoot: root, portable: false, productRoot: root, dataRoot: root,
  nodeExecutable: process.execPath, dshEntrypoint: resolve(args[1]!, 'lib/bin.js'),
}
const kernel = await startDshKernel(paths, { webStartupTimeoutMs: 30_000, maxWebStartupOutputBytes: 16_384 }, createDshEnvironment(paths))
let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stopping = true; void kernel.stop() })
console.log(`Delta kernel: ${kernel.url}`)
const code = await kernel.closed
process.exitCode = stopping ? 0 : code ?? 1
