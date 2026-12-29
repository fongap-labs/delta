import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Synthetic identity for isolated rule tests only. Never retarget the decision table.
export function writeFixtureLock(dir, versionOverride, packageManifestDigest) {
  const { upstreamTag } = JSON.parse(readFileSync(join(dir, 'engine/upstream-decisions.json'), 'utf8'))
  const version = versionOverride ?? upstreamTag.replace(/^dsh-v/, '')
  const engine = { version, ref: `dsh-v${version}`, commit: 'a'.repeat(40) }
  const source = {
    tarball_integrity: `sha256:${'b'.repeat(64)}`,
  }
  const inputs = {
    package_manifest_sha256: packageManifestDigest ?? `sha256:${'c'.repeat(64)}`,
    install_tree_sha256: `sha256:${'d'.repeat(64)}`,
  }
  writeFileSync(join(dir, 'engine/lock.json'), JSON.stringify({ schema_version: 1, engine, source }))
  writeFileSync(join(dir, 'engine/runtime-inputs.json'), JSON.stringify({ [source.tarball_integrity]: inputs }))
  return engine
}
