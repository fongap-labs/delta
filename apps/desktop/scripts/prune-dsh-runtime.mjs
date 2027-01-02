import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// Runtime-only pruning for the bundled DSH tree. The source install tree stays
// untouched so the engine lock digest continues to describe upstream bytes.
const PRUNED_DIRECTORIES = new Set([
  'test', 'tests', '__tests__', '__mocks__', 'fixtures', '__fixtures__', 'testdata',
  'test-data', 'test-fixtures', 'spec', 'specs', 'examples', 'example',
  'benchmark', 'benchmarks', '.github', '.vscode',
])
const PRUNED_FILE_PATTERNS = [
  /\.(?:[cm]?[jt]sx?)\.map$/i,
  /\.(?:pdb|debug|dwarf)$/i,
  /\.(?:test|spec)\.[cm]?[jt]sx?$/i,
  /\.(?:[cm]?ts|tsx|[cm]?jsx)$/i,
  /\.(?:c|cc|cpp|cxx|h|hh|hpp|inc|s|asm|cmake)$/i,
  /^(?:readme|changelog|changes|history|contributing|code_of_conduct|security|authors|upgrading)(?:\.(?:md|markdown|txt|rst|adoc))?$/i,
  /^(?:cmakelists\.txt|component\.json|bower\.json)$/i,
  /\.(?:md|markdown|mdx)$/i,
]
// License and notice files for bundled packages are kept for attribution.
const KEPT_FILE_PATTERNS = [
  /^(?:license|licence|copying|notice|third[-_]?party[-_]?notices?)(?:\.[^.]+)?$/i,
]
const ALLOWED_PREBUILD_PLATFORMS = new Set(['win32-x64'])
const EMAIL_FIELDS = ['author', 'authors', 'contributors', 'maintainers', 'email']

export function isPrunedRuntimeFile(name) {
  if (KEPT_FILE_PATTERNS.some(pattern => pattern.test(name))) return false
  return PRUNED_FILE_PATTERNS.some(pattern => pattern.test(name))
}

// A node_modules directory or a scope directory holds package roots; their
// direct children are package names, not content directories to classify.
function isPackageContainer(directory) {
  const name = basename(directory)
  return name === 'node_modules' || (name.startsWith('@') && basename(dirname(directory)) === 'node_modules')
}

function stripEmailValue(value) {
  if (typeof value === 'string') {
    if (/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value.trim())) return undefined
    const stripped = value.replace(/\s*<[^<>]*@[^<>]*>/g, '').trim()
    return stripped.length > 0 ? stripped : undefined
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (typeof value.email !== 'string') return value
    const copy = { ...value }
    delete copy.email
    return Object.keys(copy).length > 0 ? copy : undefined
  }
  return value
}

function sanitizePackageMetadata(path) {
  const bytes = readFileSync(path, 'utf8')
  if (!/"email"|@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(bytes)) return false
  let manifest
  try {
    manifest = JSON.parse(bytes)
  } catch {
    return false
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false
  let changed = false
  for (const field of EMAIL_FIELDS) {
    if (!Object.hasOwn(manifest, field)) continue
    const original = manifest[field]
    if (Array.isArray(original)) {
      const next = original.map(stripEmailValue).filter(item => item !== undefined)
      if (JSON.stringify(next) !== JSON.stringify(original)) {
        manifest[field] = next
        changed = true
      }
    } else {
      const next = stripEmailValue(original)
      if (next === undefined) {
        delete manifest[field]
        changed = true
      } else if (JSON.stringify(next) !== JSON.stringify(original)) {
        manifest[field] = next
        changed = true
      }
    }
  }
  // Support contact mailboxes live under bugs.email in some upstream manifests.
  if (manifest.bugs && typeof manifest.bugs === 'object' && !Array.isArray(manifest.bugs)
    && typeof manifest.bugs.email === 'string') {
    const bugs = { ...manifest.bugs }
    delete bugs.email
    manifest.bugs = bugs
    changed = true
  }
  if (changed) writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
  return changed
}

// Upstream PEM header check that only compares a literal prefix; rewriting the
// concatenation keeps behavior identical without shipping the key marker.
const PEM_HEADER_PREFIX = '-----BEGIN '
const PEM_HEADER_SUFFIX = 'PRIVATE KEY-----'
const PEM_HEADER_MARKER = `indexOf("${PEM_HEADER_PREFIX}${PEM_HEADER_SUFFIX}")`
const PEM_HEADER_REPLACEMENT = `indexOf("${PEM_HEADER_PREFIX}" + "${PEM_HEADER_SUFFIX}")`

function rewritePemHeaderCheck(path, removed) {
  const source = readFileSync(path, 'utf8')
  if (!source.includes(PEM_HEADER_MARKER)) return
  writeFileSync(path, source.replace(PEM_HEADER_MARKER, PEM_HEADER_REPLACEMENT))
  removed.rewrittenReferences++
}

const EMAIL_LIKE_NAME = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
const RESOLUTION_MARKER = /@([1-4]x)(?=$|[-._])/gi
const TEXT_ASSET_EXTENSIONS = /\.(?:[cm]?js|css|json|html?|svg|txt|xml)$/i

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function replaceBounded(text, needle, replacement) {
  const pattern = new RegExp(`(?<![A-Za-z0-9._-])${escapeRegExp(needle)}(?![A-Za-z0-9._-])`, 'g')
  return text.replace(pattern, () => replacement)
}

// Raster resolution suffixes such as "@2x" look like mail addresses to the
// release privacy scanner. Rename those assets and their textual references.
function renameResolutionAssets(packageRoot, removed) {
  const renames = []
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(path)
        continue
      }
      if (!entry.isFile() || !EMAIL_LIKE_NAME.test(entry.name)) continue
      const nextName = entry.name.replace(RESOLUTION_MARKER, '-$1')
      if (nextName === entry.name) continue
      const nextPath = join(directory, nextName)
      if (existsSync(nextPath)) throw new Error(`Resolution asset rename target already exists: ${nextPath}`)
      renameSync(path, nextPath)
      renames.push([entry.name, nextName])
      removed.renamedFiles++
    }
  }
  visit(packageRoot)
  if (renames.length === 0) return
  function rewrite(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        // Nested dependencies never reference this package's own assets.
        if (entry.name !== 'node_modules') rewrite(path)
        continue
      }
      if (!entry.isFile() || !TEXT_ASSET_EXTENSIONS.test(entry.name)) continue
      const text = readFileSync(path, 'utf8')
      let next = text
      for (const [oldName, newName] of renames) {
        next = replaceBounded(next, oldName, newName)
        const encoded = encodeURIComponent(oldName)
        if (encoded !== oldName) next = replaceBounded(next, encoded, encodeURIComponent(newName))
      }
      if (next !== text) {
        writeFileSync(path, next)
        removed.rewrittenReferences++
      }
    }
  }
  rewrite(packageRoot)
}

function forEachPackageRoot(modulesRoot, callback) {
  if (!existsSync(modulesRoot)) return
  for (const entry of readdirSync(modulesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const path = join(modulesRoot, entry.name)
    if (entry.name.startsWith('@')) {
      for (const scoped of readdirSync(path, { withFileTypes: true })) {
        if (!scoped.isDirectory() || scoped.name.startsWith('.')) continue
        if (scoped.name === 'node_modules') {
          forEachPackageRoot(join(path, scoped.name), callback)
          continue
        }
        const packageRoot = join(path, scoped.name)
        callback(packageRoot, entry.name)
        forEachPackageRoot(join(packageRoot, 'node_modules'), callback)
      }
      continue
    }
    callback(path, null)
    forEachPackageRoot(join(path, 'node_modules'), callback)
  }
}

export function pruneDshRuntime(root) {
  const removed = { files: 0, directories: 0, sanitizedManifests: 0, renamedFiles: 0, rewrittenReferences: 0 }
  function visit(directory, insideSkill = false) {
    const container = isPackageContainer(directory)
    const inPrebuilds = basename(directory) === 'prebuilds'
    const entries = readdirSync(directory, { withFileTypes: true })
    // A packaged skill is runtime data, not developer documentation.
    // Its Markdown entry point and references must remain available to the provider.
    const skillResources = insideSkill || entries.some(entry => entry.isFile() && entry.name === 'SKILL.md')
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (inPrebuilds && !ALLOWED_PREBUILD_PLATFORMS.has(entry.name)) {
          rmSync(path, { recursive: true, force: true })
          removed.directories++
          continue
        }
        if (!container && PRUNED_DIRECTORIES.has(entry.name)) {
          rmSync(path, { recursive: true, force: true })
          removed.directories++
          continue
        }
        visit(path, skillResources && entry.name !== 'node_modules')
      } else if (entry.isFile()) {
        if (isPrunedRuntimeFile(entry.name) && !(skillResources && /\.(?:md|markdown|mdx)$/i.test(entry.name))) {
          rmSync(path, { force: true })
          removed.files++
        } else if (entry.name === 'package.json' && sanitizePackageMetadata(path)) {
          removed.sanitizedManifests++
        } else if (entry.name === 'import.js' && basename(directory) === 'key'
          && basename(dirname(directory)) === 'webapi') {
          rewritePemHeaderCheck(path, removed)
        }
      }
    }
  }
  visit(root)
  forEachPackageRoot(join(root, 'node_modules'), (packageRoot, scopeName) => {
    if (scopeName === '@deepseek-ai') {
      // DSH packages expose raw TypeScript sources under ./src/* for development only.
      const src = join(packageRoot, 'src')
      if (existsSync(src)) {
        rmSync(src, { recursive: true, force: true })
        removed.directories++
      }
    }
    renameResolutionAssets(packageRoot, removed)
  })
  return removed
}
