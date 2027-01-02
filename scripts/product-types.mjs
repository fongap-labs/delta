// Compile the authoritative TypeScript sources before shipping the established JS entrypoints.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [mode, scope = 'all', ...extra] = process.argv.slice(2)
if (!['--check', '--write'].includes(mode) || !['all', 'kernel'].includes(scope) || extra.length) {
  throw new Error('Usage: node scripts/product-types.mjs --check|--write [all|kernel]')
}
const units = [
  ...readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(root, 'packages', entry.name, 'src')))
    .filter(entry => scope !== 'kernel' || JSON.parse(readFileSync(join(root, 'tsconfig.kernel.json'), 'utf8')).include.some(pattern => pattern.startsWith(`packages/${entry.name}/src/`)))
    .map(entry => ({ source: `packages/${entry.name}/src`, output: `packages/${entry.name}/src` })),
  ...(scope === 'all' ? [{ source: 'apps/desktop/resources/app', output: 'apps/desktop/resources/app' }] : []),
]
const files = directory => existsSync(directory) ? readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
  if (entry.isSymbolicLink()) throw new Error(`Unexpected symlink in product source: ${join(directory, entry.name)}`)
  const path = join(directory, entry.name)
  return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : []
}) : []
const normalize = source => source.replace(/\r\n/g, '\n')
const compiler = join(root, 'node_modules/typescript/bin/tsc')
const pinned = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies.typescript
if (!existsSync(compiler) || JSON.parse(readFileSync(join(root, 'node_modules/typescript/package.json'), 'utf8')).version !== pinned) {
  throw new Error('Install the frozen development dependencies before compiling product TypeScript.')
}
// The desktop entry uses the official Electron API types from its existing
// independently frozen development dependencies (no duplicate root pin).
const desktopRoot = join(root, 'apps/desktop')
const desktopElectron = join(desktopRoot, 'node_modules/electron')
const pinnedElectron = scope === 'all' ? JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8')).devDependencies.electron : undefined
if (scope === 'all' && (!existsSync(join(desktopElectron, 'electron.d.ts')) ||
    !existsSync(join(desktopElectron, 'package.json')) ||
    JSON.parse(readFileSync(join(desktopElectron, 'package.json'), 'utf8')).version !== pinnedElectron)) {
  throw new Error('Install the existing frozen desktop development dependencies (pnpm --dir apps/desktop install --frozen-lockfile --ignore-scripts) before compiling product TypeScript.')
}
mkdirSync(join(root, '.work'), { recursive: true })
const output = mkdtempSync(join(root, '.work/product-types-'))
try {
  const compile = spawnSync(process.execPath, [compiler, '-p', join(root, scope === 'kernel' ? 'tsconfig.kernel.json' : 'tsconfig.product.json'), '--outDir', output], {
    cwd: root, stdio: 'inherit', windowsHide: true,
  })
  if (compile.status !== 0) throw new Error('Strict product typecheck failed')
  const generated = new Map()
  const errors = []
  for (const unit of units) {
    const source = join(root, unit.source)
    for (const file of files(source).sort()) {
      if (!/\.[mc]ts$/.test(file) || /\.d\.[mc]ts$/.test(file)) continue
      const name = relative(source, file).replaceAll('\\', '/').replace(/\.([mc])ts$/, '.$1js')
      const target = `${unit.output}/${name}`
      const emitted = join(output, unit.source, name)
      const contents = `// Generated from ${relative(root, file).replaceAll('\\', '/')}; do not edit.\n${normalize(readFileSync(emitted, 'utf8'))}`
      generated.set(target, contents)
    }
    for (const file of files(join(root, unit.output))) {
      const path = relative(root, file).replaceAll('\\', '/')
      if (/\.[cm]?jsx?$/.test(path) && !generated.has(path)) errors.push(`Unmapped product JavaScript: ${path}`)
      if (/\.tsx?$/.test(path) && !/\.d\.ts$/.test(path)) errors.push(`Use .mts or .cts for current Node entrypoints: ${path}`)
    }
  }
  if (!generated.size) errors.push('No compiled product source found')
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ...units.map(unit => unit.output)], {
    cwd: root, encoding: 'utf8', windowsHide: true,
  }).split('\0')
  for (const path of tracked) {
    if (generated.has(path)) errors.push(`Generated entrypoint must not be tracked: ${path}`)
  }
  if (errors.length) throw new Error(errors.join('\n'))
  for (const [path, contents] of generated) {
    const target = join(root, path)
    if (mode === '--write') {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, contents)
    } else if (!existsSync(target) || normalize(readFileSync(target, 'utf8')) !== contents) {
      errors.push(`Out-of-date generated entrypoint: ${path}`)
    }
  }
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(`Product TypeScript (${scope}): ${generated.size} strict modules, 0 remaining legacy JS modules; ${mode === '--check' ? 'verified' : 'generated'}.`)
} finally {
  rmSync(output, { recursive: true, force: true })
}
