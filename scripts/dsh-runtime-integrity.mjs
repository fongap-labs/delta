import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

function compareNames(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

export function isEscapingRelativePath(path) {
  return typeof path !== 'string' || path === '..' || path.split(/[\\/]+/)[0] === '..'
}

export function hashInstallTree(root) {
  const base = resolve(root)
  const rootInfo = lstatSync(base)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error('Install tree root must be a real directory')
  }
  const digest = createHash('sha256')
  let files = 0
  let directories = 0
  let symlinks = 0
  let totalBytes = 0

  function visit(directory) {
    for (const name of readdirSync(directory).sort(compareNames)) {
      const path = join(directory, name)
      const relativePath = relative(base, path).split('\\').join('/')
      const info = lstatSync(path)
      if (info.isSymbolicLink()) {
        const target = readlinkSync(path)
        const absoluteTarget = resolve(dirname(path), target)
        const targetRelative = relative(base, absoluteTarget)
        if (isAbsolute(target) || isEscapingRelativePath(targetRelative) || isAbsolute(targetRelative)) {
          throw new Error(`Install tree contains an unsafe symbolic link: ${relativePath}`)
        }
        digest.update(`L\0${relativePath}\0${target}\0`)
        symlinks++
        continue
      }
      if (info.isDirectory()) {
        digest.update(`D\0${relativePath}\0`)
        directories++
        visit(path)
        continue
      }
      if (!info.isFile()) throw new Error(`Install tree contains an unsupported entry: ${relativePath}`)
      digest.update(`F\0${relativePath}\0${info.size}\0`)
      digest.update(readFileSync(path))
      files++
      totalBytes += info.size
    }
  }

  visit(base)
  return { sha256: digest.digest('hex'), files, directories, symlinks, totalBytes }
}

export function findExcludedPackagePaths(nodeModulesRoot, excludedNames) {
  if (!existsSync(nodeModulesRoot)) return []
  const excluded = excludedNames instanceof Set ? excludedNames : new Set(excludedNames)
  const found = []

  function visitPackage(packageRoot) {
    for (const entry of readdirSync(packageRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(packageRoot, entry.name)
      if (entry.name === 'node_modules') visitNodeModules(path)
      else visitPackage(path)
    }
  }

  function visitNodeModules(modulesRoot) {
    for (const entry of readdirSync(modulesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('@')) {
        const scopeRoot = join(modulesRoot, entry.name)
        for (const nested of readdirSync(scopeRoot, { withFileTypes: true })) {
          if (!nested.isDirectory()) continue
          const name = entry.name + '/' + nested.name
          const path = join(scopeRoot, nested.name)
          if (excluded.has(name)) found.push({ name, path })
          else visitPackage(path)
        }
      } else {
        const name = entry.name
        const path = join(modulesRoot, name)
        if (excluded.has(name)) found.push({ name, path })
        else visitPackage(path)
      }
    }
  }

  if (basename(resolve(nodeModulesRoot)) === 'node_modules') visitNodeModules(nodeModulesRoot)
  else visitPackage(nodeModulesRoot)
  return found
}
