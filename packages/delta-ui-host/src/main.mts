import { resolve } from 'node:path'
import { startUiHost } from './index.mjs'

const args = process.argv.slice(2)
if (args.length !== 4 || args[0] !== '--assets' || args[2] !== '--kernel') {
  throw new Error('Usage: ui-host --assets <UI artifact> --kernel <authenticated loopback URL>')
}
const url = new URL(args[3]!)
const ui = await startUiHost({ assetsRoot: resolve(args[1]!), kernel: {
  url: url.href, origin: url.origin, closed: new Promise(() => {}), stop: async () => {},
} })
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void ui.stop() })
console.log(`Delta UI: ${ui.url}`)
await ui.closed
