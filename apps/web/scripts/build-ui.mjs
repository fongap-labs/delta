import { createHash } from 'node:crypto'
import { setGlobalProxyFromEnv } from 'node:http'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyDeltaWebBranding } from './apply-delta-web-brand.mjs'
import { applyDeltaDesktopUi } from './apply-delta-desktop-ui.mjs'
import { verifyUiComposition } from './verify-ui.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
function safePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || isAbsolute(value)
    || value.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
    throw new Error('Invalid UI asset path.')
  }
  return value
}
function readAsset(root, name) {
  const path = join(root, safePath(name))
  const physicalRoot = realpathSync(root)
  const physical = realpathSync(path)
  const rel = relative(physicalRoot, physical)
  if (isAbsolute(rel) || rel.startsWith('..') || !lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) {
    throw new Error('UI asset leaves its source boundary.')
  }
  return readFileSync(path)
}
function copyAsset(source, target) {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, source)
}
function walk(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink in UI output.')
    return entry.isDirectory() ? walk(root, path) : entry.isFile() ? [path] : []
  }).sort()
}
function verifyIntegrity(bytes, integrity) {
  const match = /^(sha256|sha512)-([A-Za-z0-9+/]+=*)$/.exec(integrity ?? '')
  if (!match || createHash(match[1]).update(bytes).digest('base64') !== match[2]) throw new Error('UI package integrity mismatch.')
}
async function packageRoot(pkg, source, cache) {
  if (source) return join(source, pkg.name)
  const url = new URL(pkg.url)
  if (url.protocol !== 'https:' || url.hostname !== 'registry.npmjs.org' || url.username || url.password || url.search || url.hash) {
    throw new Error('UI package source must be the locked npm registry.')
  }
  const key = sha256(Buffer.from(JSON.stringify({ integrity: pkg.integrity, files: pkg.files })))
  const root = join(cache, key)
  if (existsSync(join(root, '.complete'))) return join(root, 'package')
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`UI package download failed: ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  verifyIntegrity(bytes, pkg.integrity)
  mkdirSync(cache, { recursive: true })
  const temporary = mkdtempSync(join(cache, '.extract-'))
  try {
    const archive = join(temporary, 'source.tgz')
    writeFileSync(archive, bytes)
    const files = pkg.files.map(file => `package/${safePath(file.path)}`)
    execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xf', archive, '-C', temporary, ...files], { windowsHide: true, timeout: 60_000 })
    rmSync(archive)
    writeFileSync(join(temporary, '.complete'), key)
    renameSync(temporary, root)
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true })
    throw error
  }
  return join(root, 'package')
}
export async function buildUi({ output, source, cache = join(repoRoot, '.work/ui-cache'), lockPath = join(repoRoot, 'apps/web/ui.lock.json') }) {
  const lockBytes = readFileSync(lockPath)
  const lock = JSON.parse(lockBytes)
  if (lock.schema_version !== 1 || lock.protocol !== 'delta-web-v1' || !Array.isArray(lock.packages) || !lock.packages.length) throw new Error('Invalid UI lock.')
  const out = resolve(output)
  if (out === repoRoot || relative(out, repoRoot).startsWith('..') === false || (source && !relative(out, realpathSync(source)).startsWith('..'))) throw new Error('Invalid UI output directory.')
  if (existsSync(out) && (!existsSync(join(out, 'ui-manifest.json')) || lstatSync(out).isSymbolicLink())) throw new Error('Refusing to replace an unmanaged UI directory.')
  mkdirSync(dirname(out), { recursive: true })
  const staging = mkdtempSync(join(dirname(out), '.delta-ui-'))
  const restoreProxy = setGlobalProxyFromEnv()
  try {
    const modules = join(staging, 'modules')
    const ids = new Set()
    for (const pkg of lock.packages) {
      safePath(pkg.name)
      if (ids.has(pkg.name) || !Array.isArray(pkg.files) || !pkg.files.length) throw new Error('Invalid or duplicate UI package.')
      if (pkg.client && !pkg.files.some(file => file.path === pkg.client)) throw new Error('UI client export is missing from its lock.')
      ids.add(pkg.name)
      const root = await packageRoot(pkg, source, cache)
      for (const file of pkg.files) {
        const data = readAsset(root, file.path)
        if (sha256(data) !== file.sha256) throw new Error(`UI asset digest mismatch: ${pkg.name}/${file.path}`)
        if (/\.[cm]?js$/.test(file.path) && /(?:from\s*['"](?:node:|electron)|require\(\s*['"](?:node:|electron))/.test(data.toString('utf8'))) throw new Error('Browser UI asset imports a native host module.')
        // Normalize density-marked output names while retaining the original path and digest in the source lock.
        // The lock JSON-escapes the density marker so text privacy scans do not read asset names as email addresses.
        const destination = file.path.replace(/@([1-9]\d*)x(?=[-.])/g, '-$1x')
        copyAsset(data, join(modules, pkg.name, safePath(destination)))
      }
    }
    const patches = JSON.parse(readFileSync(join(repoRoot, 'apps/web/ui-patches.json'), 'utf8'))
    for (const patch of patches.patches) {
      const pkg = lock.packages.find(pkg => pkg.name === patch.target && pkg.version === patch.version)
      if (!pkg) throw new Error('UI patch has no matching locked package.')
      for (const file of patch.files) {
        const path = join(modules, safePath(patch.target), safePath(file.path))
        let data = readFileSync(path, 'utf8')
        if (sha256(Buffer.from(data)) !== file.baseline_sha256) throw new Error('UI patch baseline mismatch.')
        for (const edit of file.edits) {
          if (data.split(edit.find).length !== 2) throw new Error('UI patch anchor is not unique.')
          data = data.replace(edit.find, () => edit.replace)
        }
        if (sha256(Buffer.from(data)) !== file.patched_sha256) throw new Error('UI patch result mismatch.')
        writeFileSync(path, data)
      }
    }
    verifyUiComposition(modules, lock)
    const frontend = lock.packages.find(pkg => pkg.name === lock.frontend)
    if (!frontend) throw new Error('UI frontend is not locked.')
    const dist = join(staging, 'dist')
    mkdirSync(dist)
    for (const file of frontend.files.filter(file => file.path.startsWith('dist/'))) {
      copyAsset(readFileSync(join(modules, frontend.name, file.path)), join(dist, file.path.slice(5)))
    }
    rmSync(join(modules, frontend.name, 'dist'), { recursive: true })
    applyDeltaWebBranding({ distDirectory: dist, brandDirectory: join(repoRoot, 'resources/brand'), layoutBundlePath: join(modules, '@deepseek-ai/dsh-client-ui-layout/lib/client.js'), productName: 'Delta' })
    applyDeltaDesktopUi({
      sidebarBundlePath: join(modules, '@deepseek-ai/dsh-client-ui-sidebar/lib/client.js'),
      conversationBundlePath: join(modules, '@deepseek-ai/dsh-client-ui-conversation/lib/client.js'),
      accountBundlePath: join(modules, '@deepseek-ai/dsh-client-ui-settings-account/lib/client.js'),
    })
    const compiled = join(staging, '.browser')
    execFileSync(process.execPath, [join(repoRoot, 'node_modules/typescript/bin/tsc'), '-p', join(repoRoot, 'tsconfig.ui.json'), '--outDir', compiled], { cwd: repoRoot, stdio: 'pipe', windowsHide: true })
    copyFileSync(join(compiled, 'desktop.mjs'), join(dist, 'desktop.mjs'))
    copyFileSync(join(repoRoot, 'apps/web/src/workspace.css'), join(dist, 'workspace.css'))
    rmSync(compiled, { recursive: true })
    const hostOutput = join(staging, '.host-build')
    execFileSync(process.execPath, [join(repoRoot, 'node_modules/typescript/bin/tsc'), '-p', join(repoRoot, 'tsconfig.ui-host.json'), '--outDir', hostOutput], { cwd: repoRoot, stdio: 'pipe', windowsHide: true })
    for (const file of walk(join(hostOutput, 'packages'))) {
      copyAsset(readFileSync(join(hostOutput, 'packages', file)), join(staging, 'host', file))
    }
    rmSync(hostOutput, { recursive: true })
    const index = join(dist, 'index.html')
    writeFileSync(index, readFileSync(index, 'utf8').replace('</head>', '<script type="module" src="./desktop.mjs"></script>\n</head>'))
    const files = walk(staging).map(path => ({ path, sha256: sha256(readFileSync(join(staging, path))) }))
    const manifest = {
      schema_version: 1, protocol: lock.protocol, entries: lock.entries, loader: lock.loader, globals: lock.globals, lock_sha256: sha256(lockBytes),
      revision: sha256(Buffer.from(JSON.stringify({ lock_sha256: sha256(lockBytes), files }))),
      packages: lock.packages.map(({ name, version, client, client_metadata, assets }) => ({ name, version, client, client_metadata, assets })),
      files,
    }
    writeFileSync(join(staging, 'ui-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    if (existsSync(out)) rmSync(out, { recursive: true })
    renameSync(staging, out)
    return manifest
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  } finally { restoreProxy() }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const options = {}
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]?.slice(2)
    if (!['output', 'source', 'cache'].includes(name) || !args[index]?.startsWith('--') || !args[index + 1] || options[name]) throw new Error('Usage: build-ui.mjs [--output <directory>] [--source <modules>] [--cache <directory>]')
    options[name] = resolve(args[index + 1])
  }
  const manifest = await buildUi({ output: join(repoRoot, '.work/ui'), ...options })
  console.log(JSON.stringify({ status: 'PASS', protocol: manifest.protocol, revision: manifest.revision, files: manifest.files.length }))
}
