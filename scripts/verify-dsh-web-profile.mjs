import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
function option(name) {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
  return value
}

const runtimeRoot = resolve(option('--runtime') ?? '.work/candidate-web-strict-0.4.0-rc.1')
const decisionsPath = resolve(option('--decisions') ?? 'engine/upstream-decisions.json')
const packageRoot = join(runtimeRoot, 'node_modules')
const decisions = JSON.parse(readFileSync(decisionsPath, 'utf8')).decisions
const lock = JSON.parse(readFileSync(join(repoRoot, 'engine/lock.json'), 'utf8'))
const problems = []
const uiRoot = option('--ui') ? resolve(option('--ui')) : undefined
const forbidden = [
  '@deepseek-ai/dsh-client-product-analytics',
  '@deepseek-ai/dsh-host-product-telemetry-otel',
  '@deepseek-ai/dsh-message-feedback',
  '@deepseek-ai/dsh-client-ui-message-feedback',
  '@deepseek-ai/dsh-command-feedback',
  '@deepseek-ai/dsh-session-log-deepseek',
  '@deepseek-ai/dsh-session-reference',
  '@deepseek-ai/dsh-cordis-client-runner',
  '@deepseek-ai/dsh-cordis-host-runner',
  '@deepseek-ai/dsh-plugin-market',
  '@deepseek-ai/dsh-client-remote-connection',
  '@deepseek-ai/dsh-cua',
]
const uiLock = uiRoot ? JSON.parse(readFileSync(join(repoRoot, 'apps/web/ui.lock.json'), 'utf8')) : undefined
const expectedRemotePackages = uiLock?.approved_remote_packages ?? [
  '@deepseek-ai/dsh-agent-preset-registry',
  '@deepseek-ai/dsh-commands',
  '@deepseek-ai/dsh-api-settings-controller',
  '@deepseek-ai/dsh-deepseek-account',
  '@deepseek-ai/dsh-api-terminal-controller',
  '@deepseek-ai/dsh-schedule',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-permission-presets',
  '@deepseek-ai/dsh-client-file-upload',
  '@deepseek-ai/dsh-file-reference',
  '@deepseek-ai/dsh-host-plugin-inventory',
  '@deepseek-ai/dsh-plugin-manager',
  '@deepseek-ai/dsh-client-ui-plugin-manager',
  '@deepseek-ai/dsh-client-ui-session-status',
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-api-job-controller',
  '@deepseek-ai/dsh-api-workspace-controller',
  '@deepseek-ai/dsh-api-workspace-files',
  '@deepseek-ai/dsh-web',
  '@deepseek-ai/dsh-subagent',
]
const expectedForwardedEvents = [
  'agent-preset/selected',
  'approval/request',
  'api-session/activity',
  'api-session/added',
  'api-session/error',
  'api-session/removed',
  'api-session/status',
  'auxiliary-model/changed',
  'commands/change',
  'deepseek-account/session-expired',
  'deepseek-account/model-sign-in-required',
  'credentials/record-updated',
  'credentials/reference-updated',
  'goal/activation-changed',
  'llm/adapters-updated',
  'llm/models-updated',
  'permission-presets/catalog-changed',
  'plugin-manager/changed',
  'plugin-manager/install-log',
  'plugin-manager/install-state',
  'plugin-manager/update-state',
  'settings/document-updated',
  'schedule/changed',
  'user-questions/request',
  'web/providers-changed',
]
const webPackagePath = join(packageRoot, '@deepseek-ai', 'dsh-web-app')
const webManifest = JSON.parse(readFileSync(join(webPackagePath, 'package.json'), 'utf8'))
if (webManifest.version !== lock.engine.version) problems.push('Web bundle version does not match engine lock.')

const allowedRows = readFileSync(join(webPackagePath, 'cordis.patch.yml'), 'utf8')
  .split('# ── the agent plane moves behind agent presets ──')[0]
const standardPreset = readFileSync(join(webPackagePath, 'presets', 'standard.patch.yml'), 'utf8')
function rowBlocks(source) {
  const starts = [...source.matchAll(/^[\t ]*- id:[\t ]*[^\r\n]+/gm)]
  return starts.map((match, index) => {
    const start = match.index
    const end = starts[index + 1]?.index ?? source.length
    return source.slice(start, end)
  })
}
function rowById(source, id) {
  return rowBlocks(source).find(block => new RegExp(`^[\\t ]*- id:[\\t ]*${id}[\\t ]*$`, 'm').test(block))
}
function rowDisabled(block) {
  return /^[\t ]*disabled:[\t ]*(?:true|['"]true['"])[\t ]*$/m.test(block)
}
function activePackageReferences(source) {
  const names = []
  for (const block of rowBlocks(source)) {
    if (rowDisabled(block)) continue
    for (const match of block.matchAll(/^[\t ]+name:[\t ]*['"]?(@deepseek-ai\/[^'"\r\n]+)/gm)) {
      names.push(match[1].split('/').slice(0, 2).join('/'))
    }
  }
  return names
}
const activePackages = new Set(Object.keys(webManifest.dependencies))
for (const text of [allowedRows, standardPreset]) {
  for (const name of activePackageReferences(text)) activePackages.add(name)
}
activePackages.add('@deepseek-ai/dsh-web-app')

const requiredWebRows = [
  ['plugin-inventory', '@deepseek-ai/dsh-host-plugin-inventory'],
  ['terminal-controller', '@deepseek-ai/dsh-api-terminal-controller'],
  ['ui-sidebar-browser', '@deepseek-ai/dsh-client-ui-sidebar-browser'],
  ['ui-sidebar-terminal', '@deepseek-ai/dsh-client-ui-sidebar-terminal'],
  ['ui-plugin-manager', '@deepseek-ai/dsh-client-ui-plugin-manager'],
  ['entry-customization', '@deepseek-ai/dsh-client-ui-entry-customization'],
  ...(!uiRoot ? [['ui-agent-preset', '@deepseek-ai/dsh-client-ui-agent-preset']] : []),
]
for (const [id, name] of requiredWebRows) {
  const row = rowById(allowedRows, id)
  if (!row || !row.includes(name)) problems.push(`Restored Web UI row is missing or mismatched: ${id} -> ${name}.`)
  if (!Object.hasOwn(webManifest.dependencies, name)) {
    problems.push(`Restored Web UI package is not declared by the Web bundle: ${name}.`)
  }
}
const browserRow = rowById(allowedRows, 'ui-sidebar-browser')
if (!browserRow?.includes("ctx.get('profileContext')?.name !== 'desktop'")
  || !browserRow.includes("process.env.DELTA_DESKTOP_NATIVE !== '1'")) {
  problems.push('Browser UI is not restricted to the Desktop profile or native Desktop runtime.')
}
const pluginManagerRow = rowById(allowedRows, 'plugin-manager')
if (!pluginManagerRow || rowDisabled(pluginManagerRow)) {
  problems.push('Local UI plugin manager service is not active.')
}

function resolvePackage(fromDirectory, name) {
  let directory = fromDirectory
  while (true) {
    const candidate = join(directory, 'node_modules', ...name.split('/'))
    if (existsSync(join(candidate, 'package.json'))) return candidate
    const parent = resolve(directory, '..')
    if (parent === directory) return undefined
    directory = parent
  }
}

const dependencyQueue = [...activePackages].map(name => ({ name, directory: runtimeRoot }))
const visitedPackages = new Set()
while (dependencyQueue.length > 0) {
  const { name, directory } = dependencyQueue.pop()
  const packageDir = resolvePackage(directory, name)
  if (!packageDir) {
    problems.push(`Active Web package is missing from strict runtime: ${name}.`)
    continue
  }
  if (visitedPackages.has(packageDir)) continue
  visitedPackages.add(packageDir)
  if (name.startsWith('@deepseek-ai/') && decisions[name]?.decision !== 'KEEP') {
    problems.push(`Transitive Web dependency is not KEEP: ${name} (${decisions[name]?.decision ?? 'UNREVIEWED'}).`)
  }
  const manifestPath = join(packageDir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (name.startsWith('@deepseek-ai/dsh-') && manifest.version !== lock.engine.version) {
    problems.push(`Active Web DSH package version mismatch: ${name}@${manifest.version}.`)
  }
  for (const [dependency, optional] of [
    ...Object.keys(manifest.dependencies ?? {}).map(item => [item, false]),
    ...Object.keys(manifest.optionalDependencies ?? {}).map(item => [item, true]),
  ]) {
    const dependencyPath = resolvePackage(packageDir, dependency)
    if (!dependencyPath) {
      if (!optional) problems.push(`Missing production dependency: ${name} -> ${dependency}.`)
      continue
    }
    dependencyQueue.push({ name: dependency, directory: packageDir })
  }
  for (const [peer, range] of Object.entries(manifest.peerDependencies ?? {})) {
    const peerPath = resolvePackage(packageDir, peer)
    if (!peerPath) {
      if (manifest.peerDependenciesMeta?.[peer]?.optional !== true) {
        problems.push(`Missing required peer dependency: ${name} -> ${peer}.`)
      }
      continue
    }
    dependencyQueue.push({ name: peer, directory: packageDir })
  }
}

for (const name of activePackages) {
  if (!name.startsWith('@deepseek-ai/')) continue
  if (decisions[name]?.decision !== 'KEEP') {
    problems.push(`Active Web dependency is not KEEP: ${name} (${decisions[name]?.decision ?? 'UNREVIEWED'}).`)
  }
  const packageDir = resolvePackage(runtimeRoot, name)
  if (!packageDir) {
    problems.push(`Active Web dependency is missing from strict runtime: ${name}.`)
  } else {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
    if (name.startsWith('@deepseek-ai/dsh-') && manifest.version !== lock.engine.version) {
      problems.push(`Active Web dependency version mismatch: ${name}@${manifest.version}.`)
    }
  }
}

const creatorPackage = uiRoot ? join(uiRoot, 'modules/@deepseek-ai/dsh-client-ui-entry-customization') : resolvePackage(runtimeRoot, '@deepseek-ai/dsh-client-ui-entry-customization')
if (!creatorPackage) {
  problems.push('Entry Creator UI package is missing from the strict runtime.')
} else {
  const creatorSource = uiRoot ? undefined : readFileSync(join(creatorPackage, 'src', 'client', 'index.ts'), 'utf8')
  const creatorBundle = readFileSync(join(creatorPackage, 'lib', 'client.js'), 'utf8')
  if (creatorSource !== undefined && (!creatorSource.includes("agentPreset: 'standard'") || creatorSource.includes("agentPreset: 'cordis'"))) {
    problems.push('Entry Creator source does not select the approved standard preset.')
  }
  if (!creatorBundle.includes('agentPreset:`standard`') || creatorBundle.includes('agentPreset:`cordis`')) {
    problems.push('Entry Creator bundle does not select the approved standard preset.')
  }
}

const titleLlmPackage = resolvePackage(runtimeRoot, '@deepseek-ai/dsh-session-title-llm')
if (!titleLlmPackage) {
  problems.push('Session title LLM package is missing from the strict runtime.')
} else {
  const titleSource = readFileSync(join(titleLlmPackage, 'src', 'index.ts'), 'utf8')
  const titleBundle = readFileSync(join(titleLlmPackage, 'lib', 'index.js'), 'utf8')
  const titleDefaultsToPrimary = source =>
    /id:\s*["']session-title["']\s*,\s*defaultModel:\s*["']primary["']/.test(source)
  if (!titleDefaultsToPrimary(titleSource)) {
    problems.push('Session title source does not default to the primary model.')
  }
  if (!titleDefaultsToPrimary(titleBundle)) {
    problems.push('Session title executable bundle does not default to the primary model.')
  }
}

const activeProfilePackageReferences = [
  ...activePackageReferences(allowedRows),
  ...activePackageReferences(standardPreset),
]
for (const name of forbidden) {
  const activeRows = activeProfilePackageReferences
  if (Object.hasOwn(webManifest.dependencies, name) || activeRows.includes(name)) {
    problems.push(`Forbidden package remains active in Web composition: ${name}.`)
  }
  if (existsSync(join(packageRoot, ...name.split('/')))) {
    problems.push(`Forbidden package remains in strict runtime: ${name}.`)
  }
}

const apiClient = readFileSync(join(uiRoot ? join(uiRoot, 'modules') : packageRoot, '@deepseek-ai', 'dsh-api-remotes', 'lib', 'client.js'), 'utf8')
const remoteVars = new Map()
for (const match of apiClient.matchAll(/const (TYPERT_REMOTE(?:\$\d+)?)=createTypertRemoteInfo\(\{package:`([^`,]+)`/g)) {
  remoteVars.set(match[2], match[1])
}
const start = apiClient.indexOf('for(const contribution of[')
const end = apiClient.indexOf('])disposers.push(await ctx.remote.$mount(contribution))', start)
if (start < 0 || end < 0) {
  problems.push('Trimmed API Remote client assembly is missing.')
} else {
  const activeAssembly = apiClient.slice(start, end)
  const packageByVariable = new Map([...remoteVars].map(([name, variable]) => [variable, name]))
  const variables = [...activeAssembly.matchAll(/\bTYPERT_REMOTE[$\w]*/g)].map(match => match[0])
  const mountedPackages = variables.map(variable => packageByVariable.get(variable) ?? `UNRESOLVED:${variable}`)
  const expected = [...expectedRemotePackages].sort()
  const actual = [...mountedPackages].sort()
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    problems.push(`Mounted Remote set differs from the approved list: ${JSON.stringify(actual)}.`)
  }
  for (const name of expectedRemotePackages) {
    if (!remoteVars.has(name)) problems.push(`Approved Remote is not defined in the client bundle: ${name}.`)
    if (!mountedPackages.includes(name)) problems.push(`Approved Remote is not mounted: ${name}.`)
  }
}

function compareEvents(label, source, pattern) {
  const actual = [...source.matchAll(pattern)].map(match => match[1])
  if (JSON.stringify([...actual].sort()) !== JSON.stringify([...expectedForwardedEvents].sort())
    || actual.length !== expectedForwardedEvents.length) {
    problems.push(`${label} event set differs from the approved list: ${JSON.stringify(actual)}.`)
  }
}
function eventArray(source) {
  const start = source.indexOf('API_REMOTE_FORWARDED_EVENTS = [')
  const open = start < 0 ? -1 : source.indexOf('[', start)
  const close = open < 0 ? -1 : source.indexOf(']', open)
  return open < 0 || close < 0 ? undefined : source.slice(open, close + 1)
}
const apiRemotesRoot = join(packageRoot, '@deepseek-ai', 'dsh-api-remotes')
const hostBundle = readFileSync(join(apiRemotesRoot, 'lib', 'index.js'), 'utf8')
const sourceEvents = readFileSync(join(apiRemotesRoot, 'src', 'remote-events.ts'), 'utf8')
const typedEvents = readFileSync(join(apiRemotesRoot, 'lib', 'types', 'remote-events.js'), 'utf8')
const hostEventArray = eventArray(hostBundle)
if (!hostEventArray) problems.push('Executable Host event allowlist is missing.')
else compareEvents('Executable Host bundle', hostEventArray, /\bevent:\s*"([^"]+)"/g)
const sourceEventArray = eventArray(sourceEvents)
if (!sourceEventArray) problems.push('TypeScript Host event allowlist is missing.')
else compareEvents('TypeScript Host event source', sourceEventArray, /\bevent:\s*'([^']+)'/g)
const typedEventArray = eventArray(typedEvents)
if (!typedEventArray) problems.push('Compiled Host event allowlist is missing.')
else compareEvents('Compiled Host event declaration', typedEventArray, /\bevent:\s*'([^']+)'/g)

for (const event of expectedForwardedEvents) {
  if (!hostEventArray?.includes(`event: "${event}"`)) {
    problems.push(`Executable Host bundle is missing approved event: ${event}.`)
  }
}

mkdirSync(join(repoRoot, '.work'), { recursive: true })
const temporaryHome = mkdtempSync(join(repoRoot, '.work', `web-profile-check-${randomUUID()}-`))
const entrypoint = join(runtimeRoot, 'package', 'lib', 'bin.js')
function invoke(args) {
  const result = spawnSync(process.execPath, [entrypoint, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    env: {
      ...process.env,
      DELTA_HOME: temporaryHome,
      DSH_HOME: temporaryHome,
      DSH_TELEMETRY_DISABLED: '1',
      DSH_TELEMETRY_MODE: 'DISABLED',
    },
  })
  if (result.error || result.status !== 0) {
    problems.push(`${args.join(' ')} failed: ${result.error?.message ?? result.stderr.trim()}`)
    return ''
  }
  return result.stdout
}

let webDump = ''
try {
  webDump = invoke(['--profile', 'web', '--dump-config'])
  invoke(['--profile', 'web', '--help'])
  for (const name of forbidden) {
    if (webDump.includes(name)) problems.push(`Web dump contains forbidden package name: ${name}.`)
  }
  if (!webDump.includes('@deepseek-ai/dsh-client-ui-chat')) {
    problems.push('Web dump is missing the native chat UI row.')
  }
  if (!webDump.includes('@deepseek-ai/dsh-client-ui-workspace')) {
    problems.push('Web dump is missing the native workspace UI row.')
  }
  if (!webDump.includes('@deepseek-ai/dsh-session-title-first-prompt-llm')) {
    problems.push('Web dump is missing the approved session-title provider row.')
  }
} finally {
  rmSync(temporaryHome, { recursive: true, force: true })
}

const result = {
  schema_version: 1,
  status: problems.length === 0 ? 'PASS' : 'FAIL',
  engine: lock.engine.ref,
  runtime: runtimeRoot,
  active_web_dependencies: Object.keys(webManifest.dependencies).length,
  problems,
}
console.log(JSON.stringify(result, null, 2))
if (problems.length > 0) process.exit(1)
