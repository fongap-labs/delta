/**
 * P8 product-level static verification (R8.06 slice).
 *
 * Verifies the built portable product without launching it:
 * 1. the product identity, version metadata and runtime pin in Other/VERSION.json;
 * 2. the shipped license (MIT), third-party notices and upstream copyright;
 * 3. the locale set (en-US, zh-CN only), absent legacy default_app.asar and
 *    absent build logs;
 * 4. the repository privacy/autonomy gate (delta-verify --ci) and product
 *    neutrality gate.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]
const PRODUCT = join(APP, '..')
const OTHER = join(PRODUCT, 'Other')

const results = []
function check(id, ok, detail) {
  results.push({ id, ok })
  console.log(`p8-static-verification: ${id} ${ok ? 'passed' : 'FAILED'}: ${detail}`)
}

if (!existsSync(join(APP, 'Delta.exe'))) {
  console.error(`p8-static-verification: portable App not found at ${APP}; run pnpm run package:desktop:portable or pass --app`)
  process.exit(1)
}

const metadata = JSON.parse(readFileSync(join(OTHER, 'VERSION.json'), 'utf8'))
check('product-identity', metadata.product === 'Delta' && metadata.platform === 'win32-x64',
  `product=${String(metadata.product)} platform=${String(metadata.platform)} version=${String(metadata.version)}`)
check('source-revision', typeof metadata.sourceCommit === 'string' && /^[a-f0-9]{40}$/u.test(metadata.sourceCommit) && metadata.sourceDirty === false,
  'sourceCommit is a full SHA and sourceDirty is false')
check('runtime-pin', metadata.runtime?.node === '24.22.3' && typeof metadata.electron === 'string' && metadata.electron.length > 0,
  `electron=${String(metadata.electron)} node=${String(metadata.runtime?.node)}`)

const license = readFileSync(join(OTHER, 'LICENSE'), 'utf8')
check('license-mit', /^MIT License\b/u.test(license), 'Other/LICENSE is the MIT License')
const notices = readFileSync(join(OTHER, 'THIRD_PARTY_NOTICES.md'), 'utf8')
check('third-party-notices', notices.includes('Copyright (c) 2026 DeepSeek'), 'upstream copyright notice retained in THIRD_PARTY_NOTICES.md')
const readme = readFileSync(join(OTHER, 'README.md'), 'utf8')
check('readme-bilingual', readme.includes('Delta'), 'Other/README.md identifies the Delta product')

const locales = readdirSync(join(APP, 'locales')).sort()
check('locale-set', locales.join(',') === 'en-US.pak,zh-CN.pak', `locales: ${locales.join(', ')}`)
check('no-legacy-resources', !existsSync(join(APP, 'resources', 'default_app.asar')) && !existsSync(join(APP, 'debug.log'))
  && !existsSync(join(OTHER, 'DEEPSEEK-HARNESS-MIT.txt')),
  'no default_app.asar, build log or legacy license copy')

const gates = [
  ['delta-verify-ci', [process.execPath, [join(REPO_ROOT, 'scripts', 'delta-verify.mjs'), '--ci']]],
  ['product-neutrality', [process.execPath, [join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(REPO_ROOT, 'scripts', 'verify-product-neutrality.ts')]]],
]
for (const [id, [command, args]] of gates) {
  const run = spawnSync(command, args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 600_000 })
  const tail = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim().split('\n').at(-1) ?? ''
  check(id, run.status === 0, run.status === 0 ? tail.slice(0, 200) : tail.slice(-400))
}

const failed = results.filter(result => !result.ok)
console.log(`p8-static-verification: ${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) process.exitCode = 1
