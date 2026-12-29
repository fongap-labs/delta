import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Only the engine lock selects an upstream archive. Build inputs are specific to its bytes.
export function readRuntimeInputs(lockPath = 'engine/lock.json') {
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  const inputs = JSON.parse(readFileSync(join(dirname(lockPath), 'runtime-inputs.json'), 'utf8'))
  const archive = lock.source?.tarball_integrity
  if (!/^sha256:[0-9a-f]{64}$/.test(archive) || !Object.hasOwn(inputs, archive)) {
    throw new Error('No reviewed runtime inputs for the locked DSH archive')
  }
  const { package_manifest_sha256, install_tree_sha256: legacyTree, install_tree_sha256_by_platform: platformTrees } = inputs[archive]
  let install_tree_sha256 = legacyTree
  if (platformTrees !== undefined) {
    if (!platformTrees || typeof platformTrees !== 'object' ||
        Object.keys(platformTrees).length !== 2 ||
        !/^sha256:[0-9a-f]{64}$/.test(platformTrees['linux-x64'] ?? '') ||
        !/^sha256:[0-9a-f]{64}$/.test(platformTrees['windows-x64'] ?? '') ||
        platformTrees['windows-x64'] !== legacyTree) throw new Error('Invalid platform-specific runtime inputs')
    const platform = process.platform === 'win32' ? 'windows' : process.platform
    install_tree_sha256 = platformTrees[`${platform}-${process.arch}`]
  }
  for (const digest of [package_manifest_sha256, install_tree_sha256]) {
    if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
      throw new Error('Invalid runtime input digest')
    }
  }
  return { ...lock, source: { ...lock.source, package_manifest_sha256, install_tree_sha256 } }
}
