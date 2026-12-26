/**
 * R0 official npm Runtime closure vs local product workspace audit (§10.1/§10.4/§11.1).
 *
 * Reads the single authoritative engine/lock.json, fetches the immutable
 * published metadata for that exact version from the npm registry, and
 * compares its declared dependencies with local workspace/vendor manifests
 * and the reviewed upstream decision table. Read-only; no files installed.
 *
 * Usage: node evidence/r0/r0-runtime-closure.mjs [--write]
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const WRITE = process.argv.includes('--write')
const lock = JSON.parse(readFileSync(join(ROOT, 'engine/lock.json'), 'utf8'))
const version = lock.engine.version
const expectedIntegrity = lock.source?.tarball_integrity

const response = await fetch(`https://registry.npmjs.org/@deepseek-ai/dsh/${version}`)
if (!response.ok) throw new Error(`npm registry lookup failed: HTTP ${response.status}`)
const published = await response.json()
if (published.version !== version) throw new Error(`published version mismatch: ${published.version}`)
const tarballResponse = await fetch(published.dist.tarball)
if (!tarballResponse.ok) throw new Error(`tarball download failed: HTTP ${tarballResponse.status}`)
const tarball = Buffer.from(await tarballResponse.arrayBuffer())
const sha256 = `sha256:${createHash('sha256').update(tarball).digest('hex')}`
const sha512 = `sha512-${createHash('sha512').update(tarball).digest('base64')}`
if (sha256 !== expectedIntegrity) throw new Error(`engine/lock.json tarball_integrity ${expectedIntegrity} does not match downloaded tarball ${sha256} (${tarball.length} bytes)`)
if (published.dist?.integrity && sha512 !== published.dist.integrity) throw new Error(`published dist.integrity differs from downloaded tarball sha512`)

const local = new Map()
for (const area of ['packages', 'vendor']) {
  for (const group of readdirSafe(join(ROOT, area))) {
    const candidates = area === 'vendor'
      ? [join(ROOT, area, group, 'package.json')]
      : readdirSafe(join(ROOT, area, group)).map(member => join(ROOT, area, group, member, 'package.json'))
    for (const path of candidates) {
      try {
        const manifest = JSON.parse(readFileSync(path, 'utf8'))
        if (manifest.name) local.set(manifest.name, { version: manifest.version, path: path.slice(ROOT.length + 1).replace(/\\/gu, '/') })
      } catch { /* non-package directory */ }
    }
  }
}

function readdirSafe(path) {
  try { return readdirSync(path) } catch { return [] }
}

const decisions = JSON.parse(readFileSync(join(ROOT, 'scripts/acceptance/upstream-decisions.json'), 'utf8')).decisions
const dependencies = published.dependencies ?? {}
const names = Object.keys(dependencies).sort()
const present = names.filter(name => local.has(name))
const absent = names.filter(name => !local.has(name))
const versionMismatch = present
  .filter(name => !dependencies[name].includes(local.get(name).version))
  .map(name => ({ name, required: dependencies[name], local: local.get(name).version, path: local.get(name).path }))

const report = {
  schema_version: 1,
  lock: { ref: lock.engine.ref, version: lock.engine.version, commit: lock.engine.commit, tarball_integrity: expectedIntegrity },
  published: { name: published.name, version: published.version, integrity: published.dist.integrity, verified_sha256: sha256, verified_sha512: sha512, tarball_bytes: tarball.length, engines: published.engines },
  official_direct_dependencies: names.length,
  present_locally: present.length,
  absent_locally: absent.length,
  absent_names: absent,
  version_mismatch: versionMismatch,
  privacy_rejected_absent: absent.filter(name => decisions[name]?.decision === 'REJECT'),
  conclusion: 'R0 official npm Runtime integrity is confirmed, but its declared dependency set differs from the Delta-adapted local workspace; R1/R2 adaptation is required and R3 authorization is not silently enabled.',
}
const serialized = `${JSON.stringify(report, null, 2)}\n`
if (WRITE) {
  writeFileSync(join(ROOT, 'evidence/r0/r0-runtime-closure.json'), serialized, 'utf8')
  console.log('r0-runtime-closure: wrote evidence/r0/r0-runtime-closure.json')
} else {
  console.log(serialized.trim())
}
