import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// Backend code, Node client SDKs, package metadata and licenses remain intact.
// Browser outputs are declared by the native packages, independently of the UI lock.
export function pruneKernelUi(runtimeRoot) {
  const removed = []
  const modules = join(runtimeRoot, 'node_modules')
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const root = join(directory, entry.name)
      if (entry.name.startsWith('@')) { visit(root); continue }
      const manifestPath = join(root, 'package.json')
      if (!existsSync(manifestPath)) continue
      const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (pkg.name === '@deepseek-ai/dsh-web-frontend') {
        if (existsSync(join(root, 'dist'))) { rmSync(join(root, 'dist'), { recursive: true }); removed.push(`${pkg.name}/dist`) }
      } else if (pkg.dsh?.client?.platform === 'web' && existsSync(join(root, 'lib'))) {
        for (const file of readdirSync(join(root, 'lib'))) {
          if (/^(?:client(?:\.[^/]+)?|typert\.remote-client)\.js(?:\.map)?$/.test(file) && !/\.node\.js(?:\.map)?$/.test(file)) {
            rmSync(join(root, 'lib', file)); removed.push(`${pkg.name}/lib/${file}`)
          }
        }
      }
      if (existsSync(join(root, 'node_modules'))) visit(join(root, 'node_modules'))
    }
  }
  visit(modules)
  return removed
}
