/** Static Delta source and product-policy gate; it never installs or executes project code. */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
if (args.length > 1 || (args.length === 1 && args[0] !== '--ci')) {
  process.stderr.write('delta-verify: accepted arguments are --ci or none\n')
  process.exit(64)
}

function requireFile(path, label) {
  const fullPath = join(root, path)
  if (!existsSync(fullPath)) throw new Error(`delta-verify: missing ${label}`)
  return fullPath
}

function rowBlock(source, id) {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex(line => line.trim() === `- id: ${id}`)
  if (start < 0) return ''
  let end = start + 1
  while (end < lines.length && !/^\s{4}- id: /.test(lines[end] ?? '')) end += 1
  return lines.slice(start, end).join('\n')
}

const lockPath = requireFile('upstream.lock.json', 'upstream lock')
const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
if (lock.schemaVersion !== 1
  || lock.upstream?.repository !== 'https://github.com/deepseek-ai/deepseek-harness'
  || lock.upstream?.commit !== '4b399c39a6d1479cd84ca591b4d7c88e24d38a96'
  || lock.deltaImport?.baseCommit !== '3effeb139e9af5198bfa5d380b1d3457caea4fcb') {
  throw new Error('delta-verify: source lock does not match the approved first-import baseline')
}

if (existsSync(join(root, 'packages', 'experimental'))) {
  throw new Error('delta-verify: Harness experimental package tree must not be shipped')
}

// Delta product autonomy: own data root, default model route, product title and update feed policy.
const homePathsSource = readFileSync(requireFile('packages/util/home-paths/src/index.ts', 'Delta home paths'), 'utf8')
if (!homePathsSource.includes("DELTA_HOME_DIR_NAME = '.delta'")
  || !homePathsSource.includes('[DELTA_HOME_ENV, DSH_HOME_ENV]')
  || !homePathsSource.includes('export const DELTA_HOME_ENV = \'DELTA_HOME\'')
  || !homePathsSource.includes('export const DSH_HOME_ENV = \'DSH_HOME\'')) {
  throw new Error('delta-verify: Delta must own the default data root while retaining explicit legacy DSH_HOME compatibility')
}
const baseBundlePatch = readFileSync(requireFile('packages/bundle/base/cordis.patch.yml', 'base profile patch'), 'utf8')
if (!rowBlock(baseBundlePatch, 'agent-default-model').includes('provider: deepseek-official')
  || rowBlock(baseBundlePatch, 'agent-default-model').includes('provider: deepseek-account')
  || !rowBlock(baseBundlePatch, 'llm-deepseek').includes("@deepseek-ai/dsh-llm-deepseek-api-key")
  || rowBlock(baseBundlePatch, 'llm-deepseek') === '') {
  throw new Error('delta-verify: default model route must not require the optional DeepSeek account')
}
const baseBundleManifest = JSON.parse(readFileSync(requireFile('packages/bundle/base/package.json', 'base bundle manifest'), 'utf8'))
if (baseBundleManifest.dependencies?.['@deepseek-ai/dsh-llm-deepseek-api-key'] === undefined) {
  throw new Error('delta-verify: base bundle must declare the default API-key model route')
}
const clientBuildEnvironmentSource = readFileSync(requireFile('scripts/client-build-environment.ts', 'client build environment'), 'utf8')
if (!clientBuildEnvironmentSource.includes("DSH_CLIENT_TITLE: 'Delta'")
  || clientBuildEnvironmentSource.includes("DSH_CLIENT_TITLE: 'DeepSeek Harness'")) {
  throw new Error('delta-verify: shipped client build title must be Delta')
}
const webIndex = readFileSync(requireFile('apps/web/index.html', 'web document shell'), 'utf8')
if (!webIndex.includes('<title>Delta</title>')) {
  throw new Error('delta-verify: default web document title must be Delta')
}
const updateCoordinatorSource = readFileSync(requireFile('apps/desktop/src/update-coordinator.ts', 'desktop update coordinator'), 'utf8')
if (updateCoordinatorSource.includes('/dsh-desk/')) {
  throw new Error('delta-verify: upstream-shaped update feed path binding must not be restored')
}
const settingsFileSource = readFileSync(requireFile('apps/desktop/src/settings-file.ts', 'desktop settings file'), 'utf8')
const updateChannelSource = readFileSync(requireFile('apps/desktop/src/update-channel.ts', 'desktop update channel'), 'utf8')
const autoUpdateEnvironmentSource = readFileSync(requireFile('apps/desktop/scripts/desktop-auto-update-environment.mjs', 'desktop auto-update environment'), 'utf8')
const settingsChannelTypes = readFileSync(requireFile('packages/client/ui-settings-general/src/types.ts', 'desktop channel types'), 'utf8')
if (!settingsFileSource.includes("const LEGACY_BETA_CHANNEL = 'nightly'")
  || !settingsFileSource.includes("value === LEGACY_BETA_CHANNEL ? 'beta' as const : value")
  || !updateChannelSource.includes("if (!('dshDesktopUpdateChannel' in manifest)) return 'beta'")
  || !autoUpdateEnvironmentSource.includes("env.DSH_DESKTOP_UPDATE_CHANNEL || 'beta'")
  || !autoUpdateEnvironmentSource.includes("channel !== 'beta' && channel !== 'stable'")
  || !settingsChannelTypes.includes("export type DesktopUpdateChannel = 'beta' | 'stable'")) {
  throw new Error('delta-verify: Stable/Beta update channel migration contract drifted')
}
requireFile('scripts/migrate-delta-home.ts', 'explicit Delta home migration tool')
requireFile('docs/delta/DELTA_DSH_DEPENDENCY_AUDIT.json', 'DSH dependency audit inventory')

const workspaceManifests = [
  'package.json',
  ...readdirSync(join(root, 'apps'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join('apps', entry.name, 'package.json')),
  ...readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(group => readdirSync(join(root, 'packages', group.name), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => join('packages', group.name, entry.name, 'package.json'))),
  ...readdirSync(join(root, 'vendor'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join('vendor', entry.name, 'package.json')),
].filter(path => existsSync(join(root, path)))
for (const path of workspaceManifests) {
  if (readFileSync(join(root, path), 'utf8').includes('@deepseek-ai/dsh-experimental-')) {
    throw new Error(`delta-verify: upstream experimental package referenced by workspace manifest: ${path}`)
  }
}

const corePatch = readFileSync(requireFile('packages/bundle/base/cordis.patch.yml', 'base profile patch'), 'utf8')
const webPatch = readFileSync(requireFile('packages/bundle/web-app/cordis.patch.yml', 'Web profile patch'), 'utf8')
const privacyViolations = []
const forbiddenPrivacyPackages = [
  'packages/session/session-log-deepseek',
  'packages/llm/plugin-package-inventory-deepseek',
  'packages/client/ui-settings-session-log',
  'packages/client/product-analytics',
]
for (const path of forbiddenPrivacyPackages) {
  if (existsSync(join(root, path))) privacyViolations.push('delta-verify: forbidden collection package restored: ' + path)
}
for (const path of ['tsconfig.host.json', 'tsconfig.client.json', 'tsconfig.base.json']) {
  const content = readFileSync(requireFile(path, path), 'utf8')
  if (forbiddenPrivacyPackages.some(name => content.includes(name))) {
    privacyViolations.push('delta-verify: forbidden collection project reference restored: ' + path)
  }
}
const forbiddenPrivacyProjectNames = [
  'product-analytics',
  'session-log-deepseek',
  'plugin-package-inventory-deepseek',
  'ui-settings-session-log',
]
function collectTsconfigFiles(directory, result = []) {
  if (!existsSync(directory)) return result
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!['node_modules', 'lib', 'dist'].includes(entry.name)) collectTsconfigFiles(path, result)
    } else if (entry.isFile() && /^tsconfig(?:\.[^.]+)?\.json$/u.test(entry.name)) {
      result.push(path)
    }
  }
  return result
}
for (const group of ['apps', 'packages', 'native', 'vendor']) {
  for (const path of collectTsconfigFiles(join(root, group))) {
    const content = readFileSync(path, 'utf8')
    if (forbiddenPrivacyProjectNames.some(name => content.includes(`${name}/`) || content.includes(`${name}\\`))) {
      privacyViolations.push('delta-verify: forbidden collection project reference restored: ' + relative(root, path))
    }
  }
}
const forbiddenPrivacyDependencies = [
  '@deepseek-ai/dsh-session-log-deepseek',
  '@deepseek-ai/dsh-plugin-package-inventory-deepseek',
  '@deepseek-ai/dsh-client-ui-settings-session-log',
  '@deepseek-ai/dsh-client-product-analytics',
]
for (const path of [...workspaceManifests, 'pnpm-lock.yaml']) {
  const content = readFileSync(requireFile(path, path), 'utf8')
  if (forbiddenPrivacyDependencies.some(name => content.includes(name))) {
    privacyViolations.push('delta-verify: forbidden collection dependency restored: ' + path)
  }
}
const desktopHostProcess = readFileSync(requireFile('apps/desktop/src/host-process.ts', 'desktop Host process'), 'utf8')
for (const marker of ['parsePluginOperationRecord', 'onPluginOperation', 'private stderr', 'MAX_HOST_DIAGNOSTIC_CHARS', 'message.diagnostic']) {
  if (desktopHostProcess.includes(marker)) privacyViolations.push('delta-verify: automatic Host diagnostic collection restored')
}
const fatalRecovery = readFileSync(requireFile('apps/desktop/src/fatal-recovery.ts', 'desktop fatal recovery'), 'utf8')
for (const marker of ['writeReport', 'revealReport', 'reportState', 'CRASH_REPORT_WAIT_MS', 'getDiagnosticReport']) {
  if (fatalRecovery.includes(marker)) privacyViolations.push('delta-verify: automatic recovery report interface restored')
}
const forbiddenDiagnosticFiles = [
  'apps/desktop-host/src/fatal-diagnostic.ts',
  'apps/desktop-host/src/operation-diagnostics.ts',
  'apps/desktop/src/crash-report.ts',
  'apps/desktop/src/update-cleanup-log.ts',
  'apps/desktop/src/operation-history.ts',
  'apps/desktop/src/operation-journal.ts',
  'apps/desktop/src/operation-report-job.ts',
  'apps/desktop/src/operation-report-worker.ts',
  'apps/desktop/src/operation-report.ts',
  'packages/client/ui-settings-account/src/contact-config.ts',
  'packages/client/ui-settings-account/src/client/contact-url.ts',
]
for (const path of forbiddenDiagnosticFiles) {
  if (existsSync(join(root, path))) privacyViolations.push('delta-verify: forbidden privacy collection source: ' + path)
}
const desktopMain = readFileSync(join(root, 'apps/desktop/src/main.ts'), 'utf8')
if (desktopMain.includes('DSH_DESKTOP_DIAGNOSTIC_FILE')) privacyViolations.push('delta-verify: automatic diagnostic export restored')
const accountClient = readFileSync(join(root, 'packages/client/ui-settings-account/src/client/index.ts'), 'utf8')
for (const marker of ['contactUrl(', 'deviceInfo', 'CONTACT_CONFIG_GLOBAL']) {
  if (accountClient.includes(marker)) privacyViolations.push('delta-verify: contextual feedback collection restored: ' + marker)
}
const accountProtocol = readFileSync(join(root, 'packages/account/deepseek-account/src/protocol.ts'), 'utf8')
if (accountProtocol.includes('/api/v0/users/notifications/events')) privacyViolations.push('delta-verify: interaction reporting restored')
const accountHost = readFileSync(join(root, 'packages/account/deepseek-account/src/index.ts'), 'utf8')
for (const marker of ['reportNotificationEvent', 'getDeviceIdentity', 'deviceOsVersion', "from 'node:os'"]) {
  if (accountHost.includes(marker)) privacyViolations.push('delta-verify: obsolete account reporting or device collection restored: ' + marker)
}
const notificationClient = readFileSync(join(root, 'packages/client/ui-account-notifications/src/client/index.ts'), 'utf8')
const notificationController = readFileSync(join(root, 'packages/client/ui-account-notifications/src/client/notification-controller.ts'), 'utf8')
for (const marker of ['reportNotificationEvent', 'reportEvent:', 'ctaClicked']) {
  if (notificationClient.includes(marker) || notificationController.includes(marker)) privacyViolations.push('delta-verify: notification interaction collection restored: ' + marker)
}
for (const path of ['apps/desktop/src/client-metadata.ts', 'packages/client/ui-settings-account/src/client/client-metadata.ts']) {
  const source = readFileSync(join(root, path), 'utf8')
  if (source.includes('getTimezoneOffset') || !source.includes('timezoneOffsetSeconds: 0')) privacyViolations.push('delta-verify: client timezone sampling restored: ' + path)
}
const accountHeaders = readFileSync(join(root, 'packages/account/deepseek-account/src/client-metadata.ts'), 'utf8')
if (!accountHeaders.includes("'x-client-timezone-offset': '0'")) privacyViolations.push('delta-verify: account wire timezone minimization missing')
let scannedCollectionFiles = 0
function checkCollectionSource(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!['node_modules', 'lib', 'dist', 'tests', 'fixtures', 'locale', 'locales', 'assets'].includes(entry.name)) checkCollectionSource(path)
    } else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|ya?ml|json)$/u.test(entry.name)) {
      const content = readFileSync(path, 'utf8')
      scannedCollectionFiles += 1
      const pattern = /\b(?:productAnalytics|TrackProductEvent|ProductEventMap|reportNotificationEvent|analyticsAttempt)\b|@deepseek-ai\/dsh-(?:client-product-analytics|session-telemetry(?:-otel)?|host-product-telemetry-otel|otel)|DSH_TELEMETRY_DISABLED/gu
      for (const match of content.matchAll(pattern)) {
        const line = content.slice(0, match.index).split('\n').length
        privacyViolations.push(`delta-verify: removed collection source or CLI telemetry switch restored: ${relative(root, path)}:${line}: ${match[0]}`)
      }
    }
  }
}
for (const group of ['apps', 'packages']) checkCollectionSource(join(root, group))
if (rowBlock(webPatch, 'ui-account-notifications')) privacyViolations.push('delta-verify: automatic account notification polling restored')
const extensionRegistry = readFileSync(join(root, 'packages/llm/deepseek-llm-api-extensions/src/index.ts'), 'utf8')
const extensionSerializer = readFileSync(join(root, 'packages/llm/llm-deepseek/src/request-extensions.ts'), 'utf8')
if (!extensionRegistry.includes('return APPROVED_REQUEST_EXTENSIONS.has(field)')
  || !extensionRegistry.includes('new Set<string>()')
  || !extensionRegistry.includes('!this.isRequestExtensionApproved(fieldName)')
  || !extensionSerializer.includes('!APPROVED_MESSAGES_FIELDS.has(field)')
  || !extensionSerializer.includes('approveField?.(field) !== true')) {
  privacyViolations.push('delta-verify: model request allowlist enforcement missing')
}
for (const path of ['adapter.ts', 'files-api.ts', 'listing.ts']) {
  const source = readFileSync(join(root, 'packages/llm/llm-deepseek/src', path), 'utf8')
  if (!source.includes('approvedDeepSeekAuthHeaders(')) privacyViolations.push('delta-verify: credential header allowlist missing: ' + path)
}

const sdkPatch = readFileSync(requireFile('packages/bundle/sdk-minimal/cordis.patch.yml', 'SDK profile patch'), 'utf8')
for (const patch of [corePatch, webPatch, sdkPatch]) {
  for (const id of ['session-log-deepseek', 'plugin-package-inventory-deepseek', 'ui-settings-session-log', 'product-analytics']) {
    if (rowBlock(patch, id)) privacyViolations.push('delta-verify: forbidden collection row restored: ' + id)
  }
}
for (const rowId of ['session-telemetry-otel', 'desktop-product-telemetry']) {
  if (rowBlock(corePatch, rowId) || rowBlock(webPatch, rowId)) {
    privacyViolations.push(`delta-verify: forbidden telemetry row is mounted: ${rowId}`)
  }
}
if (rowBlock(webPatch, 'product-analytics')) {
  privacyViolations.push('delta-verify: product analytics must not be assembled')
}

for (const path of [
  'packages/delta/computer-use/package.json',
  'packages/delta/browser-use/package.json',
  'packages/delta/forge/package.json',
  'packages/delta/worktree/package.json',
  'apps/desktop/portable-launcher.mjs',
  'apps/desktop/scripts/package-delta-portable.mjs',
  'docs/delta/portable/README.md',
  'docs/delta/portable/UPGRADE.md',
  'apps/desktop/resources/delta-brand/delta.ico',
  'apps/desktop/resources/delta-brand/delta-logo-256x256.png',
  'apps/desktop/resources/delta-brand/delta-logo-512x512.png',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
]) {
  requireFile(path, path)
}

const releaseManifest = JSON.parse(readFileSync(requireFile('.github/release.manifest.json', 'release manifest'), 'utf8'))
const [releaseBuild] = releaseManifest.builds ?? []
if (releaseManifest.schema_version !== 1
  || releaseManifest.target_repository !== 'fongap-labs/delta'
  || releaseManifest.builds.length !== 1
  || releaseBuild.runner_profile !== 'windows-build'
  || releaseBuild.target !== 'x86_64-pc-windows-msvc'
  || releaseBuild.assets?.join(',') !== 'Delta-win-x64.zip'
  || releaseBuild.attest_asset !== 'Delta-win-x64.zip') {
  throw new Error('delta-verify: invalid Windows x64 release contract')
}
for (const path of [releaseManifest.node_version_file, releaseBuild.script, releaseBuild.acceptance_script]) {
  if (typeof path !== 'string' || !path) throw new Error('delta-verify: incomplete release contract')
  requireFile(path, path)
}

const portablePackager = readFileSync(join(root, 'apps/desktop/scripts/package-delta-portable.mjs'), 'utf8')
const portableBuilder = readFileSync(join(root, 'apps/desktop/delta-electron-builder.config.mjs'), 'utf8')
for (const path of ['apps/desktop/scripts/desktop-auto-update-environment.mjs', 'apps/desktop/scripts/installed-update-qualification.ts']) {
  const source = readFileSync(join(root, path), 'utf8')
  for (const marker of ['download.deepseek.com', 'download-test.deepseek.com', 'bj-toc-download-test-1320056602', 'resolveDesktopUploadConfig']) {
    if (source.includes(marker)) throw new Error('delta-verify: upstream update binding restored: ' + path)
  }
}
const updateCoordinator = readFileSync(join(root, 'apps/desktop/src/update-coordinator.ts'), 'utf8')
if (!portableBuilder.includes('publish: null')
  || portableBuilder.includes('operation-report-worker')
  || !portableBuilder.includes("existsSync(join(resourcesDir, 'app-update.yml'))")
  || !portablePackager.includes("existsSync(join(electronBuilderOutput, 'resources', 'app-update.yml'))")
  || !desktopMain.includes("const policyInput: unknown = process.env.DELTA_PORTABLE === '1' ? undefined")
  || !updateCoordinator.includes("process.env.DELTA_PORTABLE !== '1' && existsSync")
  || !updateCoordinator.includes('&& hasDeltaUpdateFeed()')
  || !desktopMain.includes("const journalDirectory = process.env.DELTA_PORTABLE === '1' ? undefined")) {
  throw new Error('delta-verify: portable update isolation missing')
}
for (const marker of ["join(outputRoot, 'App')", "join(outputRoot, 'Data')", "join(outputRoot, 'Other')",
  "'Other/THIRD_PARTY_NOTICES.md'", "'Other/LICENSE'"]) {
  if (!portablePackager.includes(marker)) {
    throw new Error(`delta-verify: portable packager is missing ${marker}`)
  }
}

if (privacyViolations.length > 0) {
  process.stderr.write(`Delta privacy scan: ${scannedCollectionFiles} source files checked; ${privacyViolations.length} violations\n${privacyViolations.join('\n')}\n`)
  process.exit(1)
}
process.stdout.write(`Delta privacy scan: ${scannedCollectionFiles} source files checked; zero violations.\n`)
process.stdout.write('Delta static source and portable-product checks passed.\n')
