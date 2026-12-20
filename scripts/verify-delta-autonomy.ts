/**
 * Delta product-autonomy gate.
 *
 * Verifies that Delta owns its product identity, default model route, user-data
 * root, update/release boundaries and selective upstream intake without requiring
 * a live DeepSeek Harness checkout, account, service or upstream feed.
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/verify-delta-autonomy.ts [--write]
 *   node node_modules/tsx/dist/cli.mjs scripts/verify-delta-autonomy.ts --self-test
 */
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_DELTA_HOME_DISPLAY,
  DEFAULT_DSH_HOME_DISPLAY,
  DELTA_HOME_DIR_NAME,
  DELTA_HOME_ENV,
  DSH_HOME_ENV,
  defaultDeltaHome,
  resolveDeltaHome,
} from '../packages/util/home-paths/src/index.ts'
import { defaultLegacySource, defaultMigrationTarget } from './migrate-delta-home.ts'
import { loadCordisYaml } from './cordis-yaml.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const INVENTORY_PATH = 'docs/delta/DELTA_DSH_DEPENDENCY_AUDIT.json'

/** Audit categories required by the Delta autonomy policy. */
export type AutonomyCategory =
  | 'retained-mature-technology'
  | 'delta-owned-product'
  | 'delta-owned-capability'
  | 'delta-managed-runtime-and-capability-source'
  | 'optional-integration-or-compatibility'
  | 'test-support'

interface Manifest {
  readonly name: string
  readonly description?: string
  readonly dependencies?: Record<string, string>
  readonly optionalDependencies?: Record<string, string>
  readonly peerDependencies?: Record<string, string>
  readonly devDependencies?: Record<string, string>
}

interface WorkspacePackage {
  readonly name: string
  readonly directory: string
  readonly category: AutonomyCategory
  readonly manifest: Manifest
}

interface CompatibilityContract {
  readonly id: string
  readonly contract: string
  readonly consumers: readonly string[]
  readonly verification: string
}

interface AutonomyInventory {
  readonly schemaVersion: 1
  readonly product: 'Delta'
  readonly scope: string
  readonly classificationCounts: Readonly<Record<AutonomyCategory, number>>
  readonly workspacePackages: readonly {
    readonly name: string
    readonly directory: string
    readonly category: AutonomyCategory
  }[]
  readonly compatibilityContracts: readonly CompatibilityContract[]
  readonly removedOrIsolatedProductDependencies: readonly {
    readonly id: string
    readonly before: string
    readonly after: string
    readonly verification: string
  }[]
  readonly forbiddenProductDependencies: readonly string[]
  readonly optionalExternalServices: readonly {
    readonly id: string
    readonly service: string
    readonly requirement: string
    readonly boundary: string
  }[]
  readonly sourceRecord: {
    readonly upstreamLock: string
    readonly strategy: string
    readonly buildRequiresLiveUpstream: false
  }
}

const FORBIDDEN_ROW_IDS = new Set([
  'session-telemetry-otel',
  'host-product-telemetry-otel',
  'desktop-product-telemetry',
  'product-analytics',
  'session-log-deepseek',
  'plugin-package-inventory-deepseek',
  'ui-settings-session-log',
  'ui-account-notifications',
])

const FORBIDDEN_PACKAGES = [
  'packages/experimental',
  'packages/session/session-log-deepseek',
  'packages/llm/plugin-package-inventory-deepseek',
  'packages/client/ui-settings-session-log',
  'packages/client/product-analytics',
]

const NETWORK_SERVICE_ALLOWLIST: Readonly<Record<string, string>> = {
  'packages/account/deepseek-account/src/index.ts':
    'Optional DeepSeek account notification origin; never required for startup, task execution or model routing.',
}

const COMPATIBILITY_CONTRACTS: readonly CompatibilityContract[] = [
  {
    id: 'package-scope',
    contract: 'Existing @deepseek-ai/dsh-* workspace package names remain stable so installed plugins and profiles keep resolving.',
    consumers: ['apps/cli/package.json', 'packages/bundle/base/package.json', 'packages/bundle/web-app/package.json'],
    verification: 'scripts/verify-default-product-isolation.ts + scripts/verify-runtime-closure.ts',
  },
  {
    id: 'manifest-fields',
    contract: 'dsh.bundle, dsh.client, dsh.profile and engines.dsh remain accepted manifest compatibility fields.',
    consumers: ['packages/boot/app-boot/src/plugin-compatibility.ts', 'packages/boot/plugin-manager/src/operations.ts', 'packages/client/modules/src/index.ts'],
    verification: 'packages/boot/app-boot/tests/plugin-compatibility.spec.ts + scripts/verify-client-packages.ts',
  },
  {
    id: 'data-home-override',
    contract: 'DELTA_HOME is the canonical data-root override and ~/.delta is the default; explicit legacy DSH_HOME remains a bounded compatibility override with a non-destructive migration tool.',
    consumers: ['packages/util/home-paths/src/index.ts', 'scripts/migrate-delta-home.ts', 'apps/desktop/portable-launcher.mjs', 'apps/desktop/scripts/portable-cli-launcher.ts'],
    verification: 'packages/util/home-paths/tests/home-paths.spec.ts + scripts/migrate-delta-home.spec.ts',
  },
  {
    id: 'cli-and-protocol-aliases',
    contract: 'The dsh command, dsh:// deep-link protocol and protocol header identifiers stay available as compatibility surfaces while delta and Delta remain the standard product identity.',
    consumers: ['packages/delta/product-brand/src/index.ts', 'apps/desktop/scripts/portable-cli-launcher.ts', 'packages/account/deepseek-account/src/protocol.ts'],
    verification: 'packages/delta/product-brand/tests/brand.spec.ts + scripts/verify-public-repository-links.ts',
  },
  {
    id: 'legacy-update-channel-storage',
    contract: 'Desktop update channels use canonical stable/beta with beta default; legacy nightly values in existing settings files and packaged manifests normalize to beta on read, while new saves, headers, feeds and release inputs use only stable/beta.',
    consumers: ['apps/desktop/src/settings-file.ts', 'apps/desktop/src/update-channel.ts', 'apps/desktop/src/mandatory-update-policy.ts', 'packages/client/ui-settings-general/src/types.ts', 'apps/desktop/scripts/desktop-auto-update-environment.mjs'],
    verification: 'apps/desktop/tests/settings-file.spec.ts + apps/desktop/tests/update-settings.spec.ts + apps/desktop/tests/update-channel.spec.ts + apps/desktop/tests/desktop-auto-update-environment.spec.ts + scripts/verify-delta-autonomy.ts',
  },
  {
    id: 'optional-deepseek-account',
    contract: 'DeepSeek account login and its notification RPCs are optional external-service integrations; no default task path requires an account, and notification polling is not mounted by shipped profiles.',
    consumers: ['packages/account/deepseek-account/src/index.ts', 'packages/llm/llm-deepseek-account/src/index.ts'],
    verification: 'scripts/delta-verify.mjs + packages/bundle/web-app/tests/product-analytics.spec.ts',
  },
]

const OPTIONAL_EXTERNAL_SERVICES = [
  {
    id: 'deepseek-api-key',
    service: 'DeepSeek API endpoint configured through DEEPSEEK_API_KEY or a user-configured base URL',
    requirement: 'Optional user-provisioned model route; default route now uses this API-key route instead of the official account route.',
    boundary: 'Requests go only to the configured endpoint with the user-owned credential; unrelated models can be configured through pi-ai.',
  },
  {
    id: 'deepseek-account',
    service: 'DeepSeek account sign-in and optional notifications',
    requirement: 'Optional user action; never required to start Runtime or execute ordinary tasks.',
    boundary: 'Credentials stay in the local credential store; notification RPCs are not mounted by default profiles.',
  },
  {
    id: 'configured-connectors',
    service: 'User-installed MCP, Skills, app connectors and external Agents',
    requirement: 'Explicit installation or user action only.',
    boundary: 'Each integration carries its own permission and credential boundary; no plugin package inventory or analytics upload exists.',
  },
] as const

/** Classify a workspace package by its Delta ownership and compatibility role. */
export function classifyWorkspacePackage(directory: string, name: string): AutonomyCategory {
  if (directory.startsWith('vendor/')) return 'retained-mature-technology'
  if (directory.startsWith('packages/delta/') || name.startsWith('@delta/')) return 'delta-owned-capability'
  if (directory.startsWith('apps/')) return 'delta-owned-product'
  if (directory.startsWith('packages/test-support/')) return 'test-support'
  if (directory.startsWith('packages/account/') || directory.startsWith('packages/connector/')
    || directory.startsWith('packages/sdk/')
    || directory === 'packages/subagent/subagent-acp'
    || directory === 'packages/subagent/subagent-claude-code'
    || directory === 'packages/subagent/subagent-codex'
    || directory === 'packages/subagent/subagent-dsh-sdk'
    || directory === 'packages/client/ui-account-notifications'
    || directory === 'packages/client/ui-brand-official') return 'optional-integration-or-compatibility'
  return 'delta-managed-runtime-and-capability-source'
}

/** Workspace packages outside the shipped default runtime need one explicit role. */
export function isAllowedWorkspaceDependencyRange(_name: string, range: string): boolean {
  return range.startsWith('workspace:')
}

function readManifest(rootPath: string, path: string): Manifest {
  return JSON.parse(readFileSync(resolve(rootPath, path), 'utf8')) as Manifest
}

function loadWorkspacePackages(rootPath: string, failures: string[]): WorkspacePackage[] {
  const manifests = globSync([
    'apps/*/package.json',
    'packages/*/*/package.json',
    'vendor/*/package.json',
    'native/system/package.json',
    'native/system/packages/*/package.json',
  ], { cwd: rootPath }).map(path => path.replaceAll('\\', '/')).sort()
  const packages: WorkspacePackage[] = []
  const names = new Set<string>()
  for (const path of manifests) {
    const manifest = readManifest(rootPath, path)
    if (typeof manifest.name !== 'string' || manifest.name === '') {
      failures.push(`${path}: missing package name`)
      continue
    }
    if (names.has(manifest.name)) failures.push(`${path}: duplicate package name ${manifest.name}`)
    names.add(manifest.name)
    const directory = path.replace(/\/package\.json$/u, '')
    packages.push({ name: manifest.name, directory, category: classifyWorkspacePackage(directory, manifest.name), manifest })
    if (manifest.name.startsWith('@deepseek-ai/dsh-experimental-')) failures.push(`${path}: experimental DSH package must not be shipped`)
    for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'] as const) {
      for (const [dependency, range] of Object.entries(manifest[section] ?? {})) {
        if (dependency.startsWith('@deepseek-ai/dsh') && !isAllowedWorkspaceDependencyRange(dependency, range)) {
          failures.push(`${path}: ${dependency} must resolve from this workspace, got ${range}`)
        }
      }
    }
  }
  return packages
}

interface ParsedRow {
  id?: string
  name?: string
  config?: Record<string, unknown>
  disabled?: boolean
}

function readRows(path: string, rootPath: string, failures: string[]): ParsedRow[] {
  if (!existsSync(resolve(rootPath, path))) {
    failures.push(`${path}: missing shipped composition`)
    return []
  }
  const parsed = loadCordisYaml(readFileSync(resolve(rootPath, path), 'utf8'))
  if (!Array.isArray(parsed)) {
    failures.push(`${path}: composition must be an entry array`)
    return []
  }
  const rows: ParsedRow[] = []
  const visit = (entry: unknown): void => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return
    const record = entry as Record<string, unknown>
    if (Array.isArray(record.insert)) record.insert.forEach(visit)
    if (typeof record.id === 'string' || typeof record.name === 'string') {
      rows.push({
        ...typeof record.id === 'string' ? { id: record.id } : {},
        ...typeof record.name === 'string' ? { name: record.name } : {},
        ...typeof record.config === 'object' && record.config !== null && !Array.isArray(record.config)
          ? { config: record.config as Record<string, unknown> } : {},
        ...record.disabled === true ? { disabled: true } : {},
      })
    }
  }
  parsed.forEach(visit)
  return rows
}

function row(rows: readonly ParsedRow[], id: string): ParsedRow | undefined {
  return rows.find(entry => entry.id === id)
}

/** Whether an upstream product-service URL occurrence is confined to the optional compatibility boundary. */
export function isAllowedNetworkServiceReference(file: string): boolean {
  return Object.hasOwn(NETWORK_SERVICE_ALLOWLIST, file)
}

/**
 * Upstream product identity inside a `User-Agent` value, or undefined.
 * Matches the header or a UA-named constant, never a package name or import.
 * @param content - one source file's text.
 * @returns the offending User-Agent value when present.
 */
export function findUpstreamUserAgent(content: string): string | undefined {
  const pattern = /(?:['"]user-agent['"]|\bUSER_AGENT\b|\buserAgent\b)\s*[:=]\s*['"`]([^'"`]*deepseek-harness[^'"`]*)['"`]/iu
  return pattern.exec(content)?.[1]
}

function scanRuntimeSources(rootPath: string, failures: string[]): void {
  const files = globSync([
    'apps/*/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}',
    'packages/*/*/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}',
    'apps/desktop/portable-launcher.mjs',
  ], {
    cwd: rootPath,
    exclude: [
      '**/node_modules/**', '**/tests/**', '**/__tests__/**', '**/*.spec.*', '**/*.test.*', '**/lib/**',
      '**/locale/**', '**/locales/**', '**/fixtures/**', '**/*.d.ts',
    ],
  }).map(path => path.replaceAll('\\', '/')).sort()
  const pattern = /\b(?:harness\.deepseek\.com|download\.deepseek\.com|download-test\.deepseek\.com)\b/gu
  for (const file of files) {
    const content = readFileSync(resolve(rootPath, file), 'utf8')
    const matches = [...content.matchAll(pattern)]
    if (matches.length > 0 && !isAllowedNetworkServiceReference(file)) {
      failures.push(`${file}: upstream product service reference outside the optional compatibility boundary (${matches[0]?.[0] ?? ''})`)
    }
    const upstreamUserAgent = findUpstreamUserAgent(content)
    if (upstreamUserAgent !== undefined) {
      failures.push(`${file}: upstream product User-Agent restored (${upstreamUserAgent})`)
    }
  }
}

function checkBuildAndReleaseIndependence(rootPath: string, failures: string[]): void {
  const rootManifest = readManifest(rootPath, 'package.json')
  for (const [name, command] of Object.entries((rootManifest as Manifest & { scripts?: Record<string, string> }).scripts ?? {})) {
    if (/(?:github\.com\/deepseek-ai\/deepseek-harness|git\s+clone\b|curl\b[^\n]*deepseek-harness)/u.test(command)) {
      failures.push(`package.json script ${name}: build or test must not fetch live DSH repository/source`)
    }
  }
  const workflowFiles = globSync('.github/workflows/*.{yml,yaml}', { cwd: rootPath }).map(path => path.replaceAll('\\', '/')).sort()
  for (const file of workflowFiles) {
    const content = readFileSync(resolve(rootPath, file), 'utf8')
    if (/deepseek-harness|github\.com\/deepseek-ai\/deepseek-harness/u.test(content)) {
      failures.push(`${file}: workflow must not depend on the live DSH repository`)
    }
  }
  const lock = readFileSync(resolve(rootPath, 'pnpm-lock.yaml'), 'utf8')
  if (/github\.com\/deepseek-ai\/deepseek-harness|tarball:\s*https?:\/\/[^\n]*deepseek/iu.test(lock)) {
    failures.push('pnpm-lock.yaml: dependency lock must not fetch DSH source or upstream product tarballs')
  }
  for (const file of ['apps/desktop/src/main.ts', 'apps/desktop/src/update-coordinator.ts', 'apps/desktop/scripts/package-delta-portable.mjs', 'apps/desktop/scripts/desktop-auto-update-environment.mjs', 'apps/desktop/scripts/installed-update-qualification.ts']) {
    if (!existsSync(resolve(rootPath, file))) {
      failures.push(`${file}: missing product release/update boundary file`)
      continue
    }
    const content = readFileSync(resolve(rootPath, file), 'utf8')
    if (/download\.deepseek\.com|download-test\.deepseek\.com|bj-toc-download-test-1320056602|resolveDesktopUploadConfig/u.test(content)) {
      failures.push(`${file}: upstream release/update binding must not be restored`)
    }
  }
  const updateCoordinator = readFileSync(resolve(rootPath, 'apps/desktop/src/update-coordinator.ts'), 'utf8')
  if (!updateCoordinator.includes('isDeltaUpdateFeed') || updateCoordinator.includes('/dsh-desk/')) {
    failures.push('apps/desktop/src/update-coordinator.ts: update feed must use Delta-owned generic HTTPS policy without upstream path binding')
  }
  const updatePolicy = readFileSync(resolve(rootPath, 'apps/desktop/src/mandatory-update-policy.ts'), 'utf8')
  if (!updatePolicy.includes("hostname === 'deepseek.com' || hostname.endsWith('.deepseek.com')")) {
    failures.push('apps/desktop/src/mandatory-update-policy.ts: upstream update policy origins must remain rejected')
  }
  const settingsFile = readFileSync(resolve(rootPath, 'apps/desktop/src/settings-file.ts'), 'utf8')
  const updateChannel = readFileSync(resolve(rootPath, 'apps/desktop/src/update-channel.ts'), 'utf8')
  const autoUpdateEnvironment = readFileSync(resolve(rootPath, 'apps/desktop/scripts/desktop-auto-update-environment.mjs'), 'utf8')
  const channelTypes = readFileSync(resolve(rootPath, 'packages/client/ui-settings-general/src/types.ts'), 'utf8')
  if (!settingsFile.includes("const LEGACY_BETA_CHANNEL = 'nightly'")
    || !settingsFile.includes("value === LEGACY_BETA_CHANNEL ? 'beta' as const : value")
    || !updateChannel.includes("if (!('dshDesktopUpdateChannel' in manifest)) return 'beta'")
    || !autoUpdateEnvironment.includes("env.DSH_DESKTOP_UPDATE_CHANNEL || 'beta'")
    || !autoUpdateEnvironment.includes("channel !== 'beta' && channel !== 'stable'")
    || !channelTypes.includes("export type DesktopUpdateChannel = 'beta' | 'stable'")) {
    failures.push('desktop update channel migration contract drifted: beta default, legacy nightly read compatibility, or canonical beta/stable validation missing')
  }
  const releaseManifest = JSON.parse(readFileSync(resolve(rootPath, '.github/release.manifest.json'), 'utf8')) as {
    target_repository?: string
    builds?: { assets?: string[]; acceptances?: string[] }[]
  }
  if (releaseManifest.target_repository !== 'fongap-labs/delta'
    || releaseManifest.builds?.[0]?.assets?.join(',') !== 'Delta-win-x64.zip') {
    failures.push('.github/release.manifest.json: release target and portable asset must remain Delta-owned')
  }
}

function checkProductIdentityAndUi(rootPath: string, failures: string[]): void {
  const webIndex = readFileSync(resolve(rootPath, 'apps/web/index.html'), 'utf8')
  if (!webIndex.includes('<title>Delta</title>')) failures.push('apps/web/index.html: default document title must be Delta')
  const vite = readFileSync(resolve(rootPath, 'apps/web/vite.config.ts'), 'utf8')
  if (!vite.includes("const DEFAULT_CLIENT_TITLE = 'Delta'")) failures.push('apps/web/vite.config.ts: default client title must be Delta')
  const buildEnvironment = readFileSync(resolve(rootPath, 'scripts/client-build-environment.ts'), 'utf8')
  if (!buildEnvironment.includes("DSH_CLIENT_TITLE: 'Delta'") || buildEnvironment.includes("DSH_CLIENT_TITLE: 'DeepSeek Harness'")) {
    failures.push('scripts/client-build-environment.ts: official client build title must be Delta')
  }
  const desktopBuilder = readFileSync(resolve(rootPath, 'apps/desktop/delta-electron-builder.config.mjs'), 'utf8')
  if (!desktopBuilder.includes("productName: 'Delta'") || !desktopBuilder.includes("appId: 'org.fongap.delta'")) {
    failures.push('apps/desktop/delta-electron-builder.config.mjs: portable product identity must be Delta')
  }
  for (const path of ['apps/desktop/resources/delta-brand/delta.ico', 'apps/desktop/resources/delta-brand/delta-logo-256x256.png', 'apps/desktop/resources/delta-brand/delta-logo-512x512.png', 'packages/client/ui-brand-official/src/client/assets/delta-logo-256x256.png']) {
    if (!existsSync(resolve(rootPath, path))) failures.push(`${path}: Delta brand asset is missing`)
  }
  const brand = readFileSync(resolve(rootPath, 'packages/delta/product-brand/src/identity.ts'), 'utf8')
  for (const marker of ["PRODUCT_NAME = 'Delta'", "dataHomeEnvironment: 'DELTA_HOME'", "legacyHomeEnvironment: 'DSH_HOME'", "engineField: 'engines.dsh'"]) {
    if (!brand.includes(marker)) failures.push(`packages/delta/product-brand/src/identity.ts: missing identity marker ${marker}`)
  }
  const webRows = readRows('packages/bundle/web-app/cordis.patch.yml', rootPath, failures)
  if (webRows.some(entry => entry.name === '@deepseek-ai/dsh-client-ui-brand-official')) {
    failures.push('packages/bundle/web-app/cordis.patch.yml: upstream brand component must not be mounted in the shipped Web profile')
  }
  if (!webRows.some(entry => entry.id === 'ui-theme' && entry.name === '@deepseek-ai/dsh-client-ui-theme')) {
    failures.push('packages/bundle/web-app/cordis.patch.yml: Delta theme token owner must be mounted')
  }
  if (webRows.some(entry => entry.id === 'ui-account-notifications')) {
    failures.push('packages/bundle/web-app/cordis.patch.yml: optional account notification polling must not be mounted by default')
  }
}

function checkRuntimeAndBusinessContracts(rootPath: string, packages: readonly WorkspacePackage[], failures: string[]): void {
  if (existsSync(resolve(rootPath, 'packages/experimental'))) failures.push('packages/experimental: experimental upstream tree must not be restored')
  for (const path of FORBIDDEN_PACKAGES) {
    if (existsSync(resolve(rootPath, path))) failures.push(`${path}: removed DSH-specific product dependency must stay absent`)
  }
  const baseRows = readRows('packages/bundle/base/cordis.patch.yml', rootPath, failures)
  for (const rows of [baseRows, readRows('packages/bundle/web-app/cordis.patch.yml', rootPath, failures)]) {
    for (const entry of rows) {
      if (entry.id !== undefined && FORBIDDEN_ROW_IDS.has(entry.id)) failures.push(`shipped composition mounts forbidden row ${entry.id}`)
      if (entry.disabled !== true && entry.name !== undefined && entry.name.startsWith('@deepseek-ai/dsh-experimental-')) {
        failures.push(`shipped composition mounts experimental package ${entry.name}`)
      }
    }
  }
  if (!baseRows.some(entry => entry.id === 'product-brand' && entry.name === '@delta/product-brand' && entry.disabled !== true)) {
    failures.push('packages/bundle/base/cordis.patch.yml: @delta/product-brand must own shipped identity')
  }
  const defaultModel = row(baseRows, 'agent-default-model')?.config
  if (defaultModel === undefined || typeof defaultModel.provider !== 'string' || defaultModel.provider === 'deepseek-account') {
    failures.push('packages/bundle/base/cordis.patch.yml: default model route must not require the optional DeepSeek account')
  }
  if (defaultModel?.provider !== 'deepseek-official' || typeof defaultModel.model !== 'string') {
    failures.push('packages/bundle/base/cordis.patch.yml: default model route must use the user-provisioned API-key route')
  }
  if (!baseRows.some(entry => entry.id === 'llm-deepseek' && entry.name === '@deepseek-ai/dsh-llm-deepseek-api-key' && entry.disabled !== true)) {
    failures.push('packages/bundle/base/cordis.patch.yml: API-key model route must be mounted for the default selection')
  }
  const basePackage = packages.find(item => item.name === '@deepseek-ai/dsh-base')
  if (basePackage?.manifest.dependencies?.['@deepseek-ai/dsh-llm-deepseek-api-key'] === undefined) {
    failures.push('packages/bundle/base/package.json: API-key route dependency must be declared')
  }
  const brandPlugin = new Set(baseRows.filter(entry => entry.disabled !== true).map(entry => entry.name))
  if (!brandPlugin.has('@delta/product-brand')) failures.push('shipped base profile does not mount @delta/product-brand')
  const productNeutralitySource = readFileSync(resolve(rootPath, 'scripts/verify-product-neutrality.ts'), 'utf8')
  for (const marker of ['apps/cli', 'apps/web', 'apps/desktop', 'apps/desktop-host']) {
    if (!productNeutralitySource.includes(marker)) failures.push('scripts/verify-product-neutrality.ts: product boundary list is incomplete')
  }
  const engineContractSource = readFileSync(resolve(rootPath, 'scripts/verify-engine-contract.ts'), 'utf8')
  if (!engineContractSource.includes("CONTRACT_PACKAGE = '@deepseek-ai/dsh-agent'")) {
    failures.push('scripts/verify-engine-contract.ts: public engine contract owner is missing')
  }
  for (const contract of COMPATIBILITY_CONTRACTS) {
    for (const consumer of contract.consumers) {
      if (!existsSync(resolve(rootPath, consumer))) failures.push(`compatibility contract ${contract.id}: missing consumer ${consumer}`)
    }
  }
}

function checkDataAndConfigIndependence(rootPath: string, failures: string[]): void {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- deliberate drift guard on a constant
  if (DELTA_HOME_DIR_NAME !== '.delta') failures.push('packages/util/home-paths: default Delta home directory must be .delta')
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- deliberate drift guard on constants
  if (DEFAULT_DELTA_HOME_DISPLAY !== '~/.delta' || DEFAULT_DSH_HOME_DISPLAY !== '~/.dsh') {
    failures.push('packages/util/home-paths: default/legacy display labels drifted')
  }
  if (defaultDeltaHome() !== join(homedir(), '.delta')) failures.push('packages/util/home-paths: default home must be ~/.delta')
  if (resolveDeltaHome(undefined, {}) !== join(homedir(), '.delta')) failures.push('packages/util/home-paths: empty environment must resolve ~/.delta')
  if (resolveDeltaHome(undefined, { [DELTA_HOME_ENV]: '/tmp/delta' }) !== resolve('/tmp/delta')) {
    failures.push('packages/util/home-paths: DELTA_HOME must take precedence')
  }
  if (resolveDeltaHome(undefined, { [DSH_HOME_ENV]: '/tmp/legacy' }) !== resolve('/tmp/legacy')) {
    failures.push('packages/util/home-paths: explicit legacy DSH_HOME override must remain a bounded compatibility path')
  }
  if (defaultLegacySource({}) !== join(homedir(), '.dsh')) failures.push('scripts/migrate-delta-home.ts: legacy default source must be ~/.dsh')
  if (defaultMigrationTarget({ DSH_HOME: '/tmp/legacy' }) !== join(homedir(), '.delta')) {
    failures.push('scripts/migrate-delta-home.ts: default migration target must stay independent of DSH_HOME')
  }
  for (const file of ['apps/desktop/portable-launcher.mjs', 'apps/desktop/scripts/portable-cli-launcher.ts']) {
    const content = readFileSync(resolve(rootPath, file), 'utf8')
    if (!content.includes('DELTA_HOME')) failures.push(`${file}: portable launcher must set DELTA_HOME`)
    if (!content.includes('DSH_HOME')) failures.push(`${file}: portable launcher must retain DSH_HOME compatibility`)
  }
  const telemetrySource = readFileSync(resolve(rootPath, 'scripts/delta-verify.mjs'), 'utf8')
  for (const marker of ['DSH_TELEMETRY_DISABLED', 'session-log-deepseek', 'ui-settings-session-log', 'download.deepseek.com']) {
    if (!telemetrySource.includes(marker)) failures.push('scripts/delta-verify.mjs: privacy/update guard coverage drifted')
  }
}

function checkSelectiveUpstreamIntake(rootPath: string, failures: string[]): void {
  const lockPath = resolve(rootPath, 'upstream.lock.json')
  if (!existsSync(lockPath)) {
    failures.push('upstream.lock.json: missing source record')
    return
  }
  const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as {
    schemaVersion?: number
    upstream?: { repository?: string; commit?: string }
    deltaImport?: { baseCommit?: string; evidence?: string }
    upstreamSync?: { strategy?: string; candidates?: { upstreamPr?: number; decision?: string; reason?: string }[] }
  }
  if (lock.schemaVersion !== 1 || lock.upstream?.repository !== 'https://github.com/deepseek-ai/deepseek-harness') {
    failures.push('upstream.lock.json: immutable first-import source record is invalid')
  }
  if (typeof lock.upstream?.commit !== 'string' || !/^[a-f0-9]{40}$/u.test(lock.upstream.commit)
    || typeof lock.deltaImport?.baseCommit !== 'string' || !/^[a-f0-9]{40}$/u.test(lock.deltaImport.baseCommit)) {
    failures.push('upstream.lock.json: source pins must remain full commit identifiers')
  }
  if (lock.deltaImport?.evidence !== 'docs/delta/DELTA_FIRST_IMPORT_BASELINE.md'
    || !existsSync(resolve(rootPath, lock.deltaImport.evidence))) {
    failures.push('upstream.lock.json: first-import evidence link is missing')
  }
  if (lock.upstreamSync?.strategy !== 'selective-absorption' || !Array.isArray(lock.upstreamSync.candidates) || lock.upstreamSync.candidates.length === 0) {
    failures.push('upstream.lock.json: upstream follow-up must record selective-absorption candidates')
    return
  }
  const decisions = new Set(['absorbed', 'skipped', 'deferred'])
  for (const candidate of lock.upstreamSync.candidates) {
    if (!Number.isInteger(candidate.upstreamPr) || (candidate.decision === undefined || !decisions.has(candidate.decision))
      || typeof candidate.reason !== 'string' || candidate.reason.trim() === '') {
      failures.push('upstream.lock.json: every upstream candidate needs a PR, decision and reason')
    }
  }
  if (!lock.upstreamSync.candidates.some(candidate => candidate.decision === 'absorbed')) {
    failures.push('upstream.lock.json: selective absorption needs at least one absorbed or drill-recorded candidate')
  }
  if (!existsSync(resolve(rootPath, 'packages/llm/llm-pi-ai/src/index.ts'))) {
    failures.push('packages/llm/llm-pi-ai/src/index.ts: absorbed upstream capability path is missing')
  }
  for (const path of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'packages/delta/product-brand/README.md']) {
    if (!existsSync(resolve(rootPath, path))) failures.push(`${path}: legal/source/ownership record is missing`)
  }
  const notices = readFileSync(resolve(rootPath, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  if (!/MIT/u.test(notices) || !/Apache/u.test(notices)) failures.push('THIRD_PARTY_NOTICES.md: imported MIT and Apache notices must remain present')
}

/** Build the deterministic audit inventory for the current repository tree. */
export function buildInventory(rootPath: string = root): AutonomyInventory {
  const failures: string[] = []
  const packages = loadWorkspacePackages(rootPath, failures)
  const counts: Record<AutonomyCategory, number> = {
    'retained-mature-technology': 0,
    'delta-owned-product': 0,
    'delta-owned-capability': 0,
    'delta-managed-runtime-and-capability-source': 0,
    'optional-integration-or-compatibility': 0,
    'test-support': 0,
  }
  for (const pkg of packages) counts[pkg.category] += 1
  return {
    schemaVersion: 1,
    product: 'Delta',
    scope: 'All workspace packages and declared runtime/compatibility boundaries on main; source identity remains recorded in upstream.lock.json.',
    classificationCounts: counts,
    workspacePackages: packages.map(pkg => ({ name: pkg.name, directory: pkg.directory, category: pkg.category })),
    compatibilityContracts: COMPATIBILITY_CONTRACTS,
    removedOrIsolatedProductDependencies: [
      {
        id: 'shared-dsh-default-home',
        before: 'Default user-data root ~/.dsh with DSH_HOME as the only override; indistinguishable from upstream Harness data.',
        after: 'Default Delta root ~/.delta with DELTA_HOME precedence; explicit legacy DSH_HOME remains a bounded override; non-destructive migration copies old data only on explicit user invocation.',
        verification: 'packages/util/home-paths/tests/home-paths.spec.ts + scripts/migrate-delta-home.spec.ts',
      },
      {
        id: 'default-official-account-route',
        before: 'Base profile defaulted to deepseek-account / deepseek-flash and did not ship an API-key route.',
        after: 'Base profile mounts the user-provisioned deepseek-official API-key route and defaults to it; account login remains optional.',
        verification: 'packages/bundle/base/tests/base.spec.ts + scripts/verify-delta-autonomy.ts',
      },
      {
        id: 'upstream-build-title',
        before: 'Official client build environment embedded the DeepSeek Harness title.',
        after: 'Official and local Delta build environments embed the Delta title.',
        verification: 'scripts/client-build-environment.client.spec.ts + scripts/verify-delta-autonomy.ts',
      },
      {
        id: 'upstream-update-feed-path',
        before: 'Desktop update feed validation required an upstream-shaped /dsh-desk/<id>/feeds/... path.',
        after: 'Desktop accepts only explicitly packaged generic HTTPS Delta feeds ending in YAML; all deepseek.com origins remain rejected.',
        verification: 'apps/desktop/src/update-coordinator.ts + scripts/verify-delta-autonomy.ts',
      },
      {
        id: 'legacy-nightly-update-channel',
        before: 'Desktop update channel defaults, packaging metadata, feeds and UI used nightly as the primary channel.',
        after: 'Canonical channels are stable and beta with beta default; legacy nightly values in stored settings and old application manifests normalize to beta on read and migrate on next write; release inputs reject other channel values.',
        verification: 'apps/desktop/tests/settings-file.spec.ts + apps/desktop/tests/update-settings.spec.ts + apps/desktop/tests/update-channel.spec.ts + apps/desktop/tests/desktop-auto-update-environment.spec.ts + scripts/verify-delta-autonomy.ts',
      },
    ],
    forbiddenProductDependencies: [
      ...FORBIDDEN_PACKAGES,
      'product telemetry, analytics, session-log upload and plugin package inventory packages',
      'automatic upstream update feeds, upstream download origins and mandatory-update origins',
      'live DeepSeek Harness repository clones or source fetches during build, test or release',
      'experimental @deepseek-ai/dsh-experimental-* packages in shipped compositions',
    ],
    optionalExternalServices: OPTIONAL_EXTERNAL_SERVICES.map(service => ({ ...service })),
    sourceRecord: {
      upstreamLock: 'upstream.lock.json',
      strategy: 'selective-absorption',
      buildRequiresLiveUpstream: false,
    },
  }
}

/** Run every autonomy check for one repository root. */
export function auditDeltaAutonomy(rootPath: string = root): { violations: string[]; packages: number; inventory: AutonomyInventory } {
  const failures: string[] = []
  const packages = loadWorkspacePackages(rootPath, failures)
  checkProductIdentityAndUi(rootPath, failures)
  checkRuntimeAndBusinessContracts(rootPath, packages, failures)
  checkDataAndConfigIndependence(rootPath, failures)
  checkBuildAndReleaseIndependence(rootPath, failures)
  scanRuntimeSources(rootPath, failures)
  checkSelectiveUpstreamIntake(rootPath, failures)
  return { violations: [...new Set(failures)], packages: packages.length, inventory: buildInventory(rootPath) }
}

function selfTest(): void {
  if (classifyWorkspacePackage('vendor/cordis', '@deepseek-ai/cordis') !== 'retained-mature-technology') throw new Error('self-test: vendor classification failed')
  if (classifyWorkspacePackage('packages/delta/memory', '@delta/memory') !== 'delta-owned-capability') throw new Error('self-test: Delta capability classification failed')
  if (classifyWorkspacePackage('apps/web', '@deepseek-ai/dsh-web-frontend') !== 'delta-owned-product') throw new Error('self-test: product app classification failed')
  if (isAllowedWorkspaceDependencyRange('@deepseek-ai/dsh-agent', '^0.2.0')) throw new Error('self-test: non-workspace DSH dependency accepted')
  if (!isAllowedWorkspaceDependencyRange('@deepseek-ai/dsh-agent', 'workspace:*')) throw new Error('self-test: workspace DSH dependency rejected')
  if (isAllowedNetworkServiceReference('apps/new-product/src/client.ts')) throw new Error('self-test: unrestricted upstream service reference accepted')
  if (!isAllowedNetworkServiceReference('packages/account/deepseek-account/src/index.ts')) throw new Error('self-test: bounded compatibility reference rejected')
  if (findUpstreamUserAgent("const USER_AGENT = 'deepseek-harness/0.0.1'") === undefined) throw new Error('self-test: upstream User-Agent not detected')
  if (findUpstreamUserAgent("const headers = { 'user-agent': 'deepseek-harness/0.0.1' }") === undefined) throw new Error('self-test: upstream User-Agent header not detected')
  if (findUpstreamUserAgent("const USER_AGENT = 'delta/1.0.0 (+https://github.com/fongap-labs/delta)'") !== undefined) throw new Error('self-test: Delta User-Agent rejected')
  console.log('verify-delta-autonomy: self-test detected every fabricated violation.')
}

function main(): void {
  const args = process.argv.slice(2)
  if (args.includes('--self-test')) {
    selfTest()
    return
  }
  if (args.some(arg => arg !== '--write')) throw new Error(`unknown argument: ${args.find(arg => arg !== '--write')}`)
  const result = auditDeltaAutonomy(root)
  if (args.includes('--write')) {
    writeFileSync(resolve(root, INVENTORY_PATH), `${JSON.stringify(result.inventory, null, 2)}\n`)
    console.log(`verify-delta-autonomy: wrote ${INVENTORY_PATH} (${result.packages} packages).`)
  }
  if (result.violations.length > 0) {
    console.error('verify-delta-autonomy: product autonomy violations found:')
    for (const violation of result.violations) console.error(`  ${violation}`)
    process.exitCode = 1
    return
  }
  const expected = `${JSON.stringify(result.inventory, null, 2)}\n`
  const inventoryFile = resolve(root, INVENTORY_PATH)
  if (!existsSync(inventoryFile)) {
    console.error(`verify-delta-autonomy: missing ${INVENTORY_PATH}; run with --write and commit the audit inventory.`)
    process.exitCode = 1
    return
  }
  if (readFileSync(inventoryFile, 'utf8') !== expected) {
    console.error(`verify-delta-autonomy: ${INVENTORY_PATH} is stale; rerun with --write and review the dependency diff.`)
    process.exitCode = 1
    return
  }
  console.log(`verify-delta-autonomy: ${result.packages} workspace packages audited; zero product-autonomy violations; inventory current.`)
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
