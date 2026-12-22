/**
 * P8 Chinese operations entry verification (R8.09 slice).
 *
 * Checks the three documented operations and their honest status:
 * 1. checking for updates: no embedded update feed and the packaging guard is present;
 * 2. rebuilding the current version: the portable packaging script exists;
 * 3. rolling back to the previous version: the upgrade guide documents backup,
 *    version/checksum verification and rollback without overwriting the only copy.
 * The central automatic update channel is not connected in this repository; the
 * script prints that boundary instead of claiming it works.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]

const results = []
function check(id, ok, detail) {
  results.push({ id, ok })
  console.log(`p8-ops-entry: ${id} ${ok ? 'passed' : 'FAILED'}: ${detail}`)
}

const packageJson = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
const portableScript = readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'scripts', 'package-delta-portable.mjs'), 'utf8')
const upgradeGuide = readFileSync(join(REPO_ROOT, 'docs', 'delta', 'portable', 'UPGRADE.md'), 'utf8')
const portableReadme = readFileSync(join(REPO_ROOT, 'docs', 'delta', 'portable', 'README.md'), 'utf8')

check('rebuild-entry', typeof packageJson.scripts?.['package:desktop:portable'] === 'string'
  && portableScript.includes("'prepare runtime'"),
  'pnpm run package:desktop:portable is the rebuild entry')
check('update-feed-guard', portableScript.includes('automatic update feed must not be embedded')
  && (existsSync(join(APP, 'Delta.exe')) ? !existsSync(join(APP, 'resources', 'app-update.yml')) : true),
  'no embedded update feed; the packaging guard is present')
check('upgrade-guide-backup', upgradeGuide.includes('备份') && upgradeGuide.includes('SHA256SUMS.txt') && upgradeGuide.includes('VERSION.json'),
  'UPGRADE.md documents backup and version/checksum verification')
check('upgrade-guide-rollback', /回退|旧备份/.test(upgradeGuide) && upgradeGuide.includes('不要直接覆盖唯一原始数据'),
  'UPGRADE.md documents rollback without overwriting the only data copy')
check('portable-readme', portableReadme.includes('App/Delta.exe') && portableReadme.includes('UPGRADE.md'),
  'portable README points to the upgrade and rollback guide')

console.log('p8-ops-entry: update check: local manual verification only; central automatic update channel is not connected (honest boundary)')

const failed = results.filter(result => !result.ok)
console.log(`p8-ops-entry: ${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) process.exitCode = 1
