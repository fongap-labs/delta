import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { hashInstallTree } from '../../../scripts/dsh-runtime-integrity.mjs'

function readsZod(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (readsZod(path)) return true
    } else if (/\.(?:[cm]?js|[cm]?ts|tsx|jsx|json)$/.test(entry.name)) {
      if (/["'`]zod(?:\/|["'`])/.test(readFileSync(path, 'utf8'))) return true
    }
  }
  return false
}

export function compactRuntimeZod(modules) {
  const scope = join(modules, '@deepseek-ai')
  const sharedModules = join(scope, 'node_modules')
  if (existsSync(sharedModules)) throw new Error('DSH scope already has a shared dependency directory.')
  const packages = readdirSync(scope, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(scope, entry.name))
  const duplicateRoots = []
  const fallbackRoots = []
  for (const path of packages) {
    const local = join(path, 'node_modules', 'zod')
    if (existsSync(local)) {
      const meta = JSON.parse(readFileSync(join(local, 'package.json'), 'utf8'))
      if (meta.name === 'zod' && meta.version === '4.6.6' && !existsSync(join(local, 'node_modules'))) {
        duplicateRoots.push(local)
      }
    } else if (readsZod(path)) {
      fallbackRoots.push(local)
    }
  }
  if (duplicateRoots.length < 2) return
  const [first] = duplicateRoots
  const digest = hashInstallTree(first).sha256
  for (const path of duplicateRoots.slice(1)) {
    if (hashInstallTree(path).sha256 !== digest) throw new Error('Nested Zod copies differ.')
  }
  const fallback = join(modules, 'zod')
  for (const path of fallbackRoots) {
    mkdirSync(join(path, '..'), { recursive: true })
    cpSync(fallback, path, { recursive: true, errorOnExist: true, force: false })
  }
  mkdirSync(sharedModules)
  cpSync(first, join(sharedModules, 'zod'), { recursive: true, errorOnExist: true, force: false })
  for (const path of duplicateRoots) rmSync(path, { recursive: true })
}
