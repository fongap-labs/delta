import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyRuleFile, patchRule } from './dsh-patch-rules.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const verifier = join(repoRoot, 'scripts', 'verify-dsh-web-profile.mjs')
const sourceRoot = resolve(process.env.DELTA_WEB_PROFILE_SOURCE
  ?? join(repoRoot, '.work', 'candidate-runtime-0.4.0-rc.1'))
const workRoot = join(repoRoot, '.work')
const profilePatches = [
  '03-trim-web-native-ui.json',
  '04-trim-web-api-remotes.json',
  '08-entry-creator-approved-preset.json',
  '09-session-title-primary-default.json',
].map(file => JSON.parse(readFileSync(join(
  repoRoot, 'engine', 'dsh-patches', '0.4.0-rc.1', file,
), 'utf8')))
const readSources = [
  'node_modules/@deepseek-ai/dsh-web-app/package.json',
  'node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml',
  'node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml',
  'node_modules/@deepseek-ai/dsh-client-ui-entry-customization/src/client/index.ts',
  'node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js',
  'node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js',
  'node_modules/@deepseek-ai/dsh-api-remotes/lib/index.js',
  'node_modules/@deepseek-ai/dsh-api-remotes/src/remote-events.ts',
  'node_modules/@deepseek-ai/dsh-api-remotes/lib/types/remote-events.js',
  'node_modules/@deepseek-ai/dsh-session-title-llm/src/index.ts',
  'node_modules/@deepseek-ai/dsh-session-title-llm/lib/index.js',
]
const forbiddenPackages = [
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

function patchSource(relative, source) {
  const packageRelative = relative.slice('node_modules/'.length)
  for (const patch of profilePatches) {
    if (!packageRelative.startsWith(`${patch.target}/`)) continue
    const file = patch.files.find(entry => entry.path === packageRelative.slice(patch.target.length + 1))
    if (!file) continue

    let digest = createHash('sha256').update(source).digest('hex')
    if (digest === file.patched_sha256) continue
    if (digest !== file.baseline_sha256) {
      throw new Error(`Profile test source digest mismatch: ${patch.patch_id}/${file.path}`)
    }
    const rule = patch.rule_id && patchRule(patch)
    if (rule) {
      source = applyRuleFile(rule, rule.files.find(entry => entry.path === file.path),
        Buffer.from(source), patch.version).bytes.toString('utf8')
    }
    for (const edit of file.edits ?? []) {
      const count = source.split(edit.find).length - 1
      if (count !== 1) {
        throw new Error(`Profile test patch anchor mismatch: ${patch.patch_id}/${file.path} (${count})`)
      }
      source = source.replace(edit.find, edit.replace)
    }
    digest = createHash('sha256').update(source).digest('hex')
    if (digest !== file.patched_sha256) {
      throw new Error(`Profile test patched digest mismatch: ${patch.patch_id}/${file.path}`)
    }
  }
  return source
}

function copyDetached(source, destination) {
  mkdirSync(dirname(destination), { recursive: true })
  rmSync(destination, { force: true })
  copyFileSync(source, destination)
}

function copyProfileSource(relative, destination) {
  const source = join(sourceRoot, relative)
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, patchSource(relative, readFileSync(source, 'utf8')))
}

function buildFixture(root) {
  const sourceModules = join(sourceRoot, 'node_modules')
  const targetModules = join(root, 'node_modules')
  mkdirSync(targetModules, { recursive: true })
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const from = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' && directory !== sourceModules) continue
        visit(from)
        continue
      }
      if (entry.name !== 'package.json') continue
      const relative = from.slice(sourceModules.length + 1)
      const manifest = JSON.parse(patchSource(
        `node_modules/${relative}`,
        readFileSync(from, 'utf8'),
      ))
      if (forbiddenPackages.includes(manifest.name)) continue
      const target = join(targetModules, relative)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, `${JSON.stringify({
        name: manifest.name,
        version: manifest.version,
        dependencies: manifest.dependencies,
        optionalDependencies: manifest.optionalDependencies,
        peerDependencies: manifest.peerDependencies,
        peerDependenciesMeta: manifest.peerDependenciesMeta,
      }, null, 2)}\n`)
    }
  }
  visit(sourceModules)
  for (const relative of readSources) copyProfileSource(relative, join(root, relative))

  const fakeEntrypoint = join(root, 'package', 'lib', 'bin.js')
  mkdirSync(dirname(fakeEntrypoint), { recursive: true })
  writeFileSync(fakeEntrypoint, [
    'const args = process.argv.slice(2)',
    'if (args.includes("--help")) console.log("Usage: dsh --profile web")',
    'else console.log("name: \'@deepseek-ai/dsh-client-ui-chat\'\\nname: \'@deepseek-ai/dsh-client-ui-workspace\'\\nname: \'@deepseek-ai/dsh-session-title-first-prompt-llm\'")',
    '',
  ].join('\n'))

  const decisions = JSON.parse(readFileSync(join(repoRoot, 'engine', 'upstream-decisions.json'), 'utf8'))
  for (const [name, value] of Object.entries(decisions.decisions)) {
    if (!value || value.decision !== 'UNREVIEWED') continue
    if (existsSync(join(targetModules, ...name.split('/'), 'package.json'))) {
      decisions.decisions[name] = {
        decision: 'KEEP',
        reason: 'KEEP (test fixture only): closure entry resolved for verifier negative tests.',
      }
    }
  }
  function markMissing(rootDirectory, relativePrefix = '') {
    for (const entry of readdirSync(rootDirectory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('@')) {
        markMissing(join(rootDirectory, entry.name), `${relativePrefix}${entry.name}/`)
        continue
      }
      const name = relativePrefix ? `${relativePrefix}${entry.name}` : entry.name
      if (name.includes('node_modules')) continue
      if (!existsSync(join(rootDirectory, entry.name, 'package.json'))) continue
      if (!decisions.decisions[name] || decisions.decisions[name].decision === 'UNREVIEWED') {
        decisions.decisions[name] = {
          decision: 'KEEP',
          reason: 'KEEP (test fixture only): closure entry resolved for verifier negative tests.',
        }
      }
    }
  }
  markMissing(targetModules)
  const decisionsPath = join(root, 'decisions.json')
  writeFileSync(decisionsPath, `${JSON.stringify(decisions, null, 2)}\n`)
  return decisionsPath
}

function runVerifier(root, decisionsPath) {
  const result = spawnSync(process.execPath, [verifier, '--runtime', root, '--decisions', decisionsPath], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  let parsed
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    throw new Error(`Verifier did not return JSON (exit ${result.status}): ${output.slice(-1200)}`)
  }
  return { status: result.status, output, parsed }
}

test('Web profile verifier catches privacy, Host, Remote, version and closure regressions', t => {
  if (!existsSync(join(sourceRoot, 'node_modules'))) {
    throw new Error(`Prepared Web runtime fixture source is missing: ${sourceRoot}`)
  }
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'web-profile-verifier-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const decisionsPath = buildFixture(root)
  const hostBundle = join(root, 'node_modules', '@deepseek-ai', 'dsh-api-remotes', 'lib', 'index.js')
  const clientBundle = join(root, 'node_modules', '@deepseek-ai', 'dsh-api-remotes', 'lib', 'client.js')
  const webRowsPath = join(root, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'cordis.patch.yml')
  const originals = new Map(readSources.map(relative => [relative, readFileSync(join(root, relative), 'utf8')]))
  const restore = relative => copyProfileSource(relative, join(root, relative))

  const baseline = runVerifier(root, decisionsPath)
  assert.equal(baseline.status, 0, baseline.output)
  assert.equal(baseline.parsed.status, 'PASS')

  const titleSourcePath = join(root, 'node_modules/@deepseek-ai/dsh-session-title-llm/src/index.ts')
  const titleBundlePath = join(root, 'node_modules/@deepseek-ai/dsh-session-title-llm/lib/index.js')
  const titleSource = originals.get('node_modules/@deepseek-ai/dsh-session-title-llm/src/index.ts')
  const titleBundle = originals.get('node_modules/@deepseek-ai/dsh-session-title-llm/lib/index.js')
  const auxiliaryTitleSource = titleSource.replace(
    "id: 'session-title', defaultModel: 'primary', defaultEffort:",
    "id: 'session-title', defaultModel: 'auxiliary', defaultEffort:",
  )
  const auxiliaryTitleBundle = titleBundle.replace(
    'defaultModel: "primary",',
    'defaultModel: "auxiliary",',
  )
  assert.notEqual(auxiliaryTitleSource, titleSource)
  assert.notEqual(auxiliaryTitleBundle, titleBundle)
  writeFileSync(titleSourcePath, auxiliaryTitleSource)
  writeFileSync(titleBundlePath, auxiliaryTitleBundle)
  const titleRouteFailure = runVerifier(root, decisionsPath)
  assert.equal(titleRouteFailure.status, 1)
  assert.ok(titleRouteFailure.parsed.problems.includes(
    'Session title source does not default to the primary model.',
  ))
  assert.ok(titleRouteFailure.parsed.problems.includes(
    'Session title executable bundle does not default to the primary model.',
  ))
  restore('node_modules/@deepseek-ai/dsh-session-title-llm/src/index.ts')
  restore('node_modules/@deepseek-ai/dsh-session-title-llm/lib/index.js')

  const sessionLogPackage = join(root, 'node_modules/@deepseek-ai/dsh-session-log-deepseek')
  mkdirSync(sessionLogPackage, { recursive: true })
  writeFileSync(join(sessionLogPackage, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-session-log-deepseek',
    version: '0.4.0-rc.1',
  }))
  const sessionLogFailure = runVerifier(root, decisionsPath)
  assert.equal(sessionLogFailure.status, 1)
  assert.ok(sessionLogFailure.parsed.problems.includes(
    'Forbidden package remains in strict runtime: @deepseek-ai/dsh-session-log-deepseek.',
  ))
  rmSync(sessionLogPackage, { recursive: true, force: true })

  const creatorBundlePath = join(root, 'node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js')
  const creatorBundle = originals.get('node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js')
  const unavailablePreset = creatorBundle.replace('agentPreset:`standard`', 'agentPreset:`cordis`')
  assert.notEqual(unavailablePreset, creatorBundle)
  writeFileSync(creatorBundlePath, unavailablePreset)
  const creatorFailure = runVerifier(root, decisionsPath)
  assert.equal(creatorFailure.status, 1)
  assert.ok(creatorFailure.parsed.problems.includes(
    'Entry Creator bundle does not select the approved standard preset.',
  ), creatorFailure.parsed.problems.join(' | '))
  restore('node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js')

  const webRows = originals.get('node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml')
  const browserGateRemoved = webRows.replace(
    "process.env.DELTA_DESKTOP_NATIVE !== '1'",
    "process.env.DELTA_DESKTOP_NATIVE !== '0'",
  )
  assert.notEqual(browserGateRemoved, webRows)
  writeFileSync(webRowsPath, browserGateRemoved)
  const browserGateFailure = runVerifier(root, decisionsPath)
  assert.equal(browserGateFailure.status, 1)
  assert.ok(browserGateFailure.parsed.problems.includes(
    'Browser UI is not restricted to the Desktop profile or native Desktop runtime.',
  ))
  restore('node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml')

  const hostText = originals.get('node_modules/@deepseek-ai/dsh-api-remotes/lib/index.js')
  const injectedHost = hostText.replace(
    '];\n//#endregion\n//#region lib/types/index.js',
    '\t{\n\t\tevent: "plugin-market/changed",\n\t\tmode: "emit"\n\t},\n];\n//#endregion\n//#region lib/types/index.js',
  )
  assert.notEqual(injectedHost, hostText)
  writeFileSync(hostBundle, injectedHost)
  const hostFailure = runVerifier(root, decisionsPath)
  assert.equal(hostFailure.status, 1)
  assert.ok(hostFailure.parsed.problems.some(problem =>
    problem.startsWith('Executable Host bundle event set differs') && problem.includes('plugin-market/changed')))
  restore('node_modules/@deepseek-ai/dsh-api-remotes/lib/index.js')

  const standardText = originals.get('node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml')
  const activeMarketRow = `${standardText.trimEnd()}\n          - id: forbidden-market-test\n            name: '@deepseek-ai/dsh-plugin-market'\n`
  writeFileSync(join(root, 'node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml'), activeMarketRow)
  const marketFailure = runVerifier(root, decisionsPath)
  assert.equal(marketFailure.status, 1)
  assert.ok(marketFailure.parsed.problems.some(problem =>
    problem === 'Forbidden package remains active in Web composition: @deepseek-ai/dsh-plugin-market.'))
  restore('node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml')

  const clientText = originals.get('node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js')
  const injectedClient = clientText.replace(
    'for(const contribution of[',
    'const TYPERT_REMOTE$35=createTypertRemoteInfo({package:`@deepseek-ai/dsh-plugin-manager`});'
    + 'const TYPERT_REMOTE$36=createTypertRemoteInfo({package:`@deepseek-ai/dsh-client-product-analytics`});'
    + 'for(const contribution of[TYPERT_REMOTE$35,TYPERT_REMOTE$36,',
  )
  assert.notEqual(injectedClient, clientText)
  writeFileSync(clientBundle, injectedClient)
  const clientFailure = runVerifier(root, decisionsPath)
  assert.equal(clientFailure.status, 1)
  assert.ok(clientFailure.parsed.problems.some(problem =>
    problem.startsWith('Mounted Remote set differs') && problem.includes('@deepseek-ai/dsh-plugin-manager')),
  clientFailure.parsed.problems.join(' | '))
  restore('node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js')

  const probeVariable = [...clientText.matchAll(
    /const (TYPERT_REMOTE(?:\$\d+)?)=createTypertRemoteInfo\(\{package:`@deepseek-ai\/dsh-client-ui-plugin-manager`,methods:\{"pluginRegistryProbe\/fastest"/g,
  )][0]?.[1]
  assert.ok(probeVariable, 'Plugin registry probe Remote descriptor is present')
  const probeMount = clientText.replace(
    new RegExp(`${probeVariable.replace('$', '\\$')},`),
    '',
  )
  assert.notEqual(probeMount, clientText)
  writeFileSync(clientBundle, probeMount)
  const probeFailure = runVerifier(root, decisionsPath)
  assert.equal(probeFailure.status, 1)
  assert.ok(probeFailure.parsed.problems.includes(
    'Approved Remote is not mounted: @deepseek-ai/dsh-client-ui-plugin-manager.',
  ), probeFailure.parsed.problems.join(' | '))
  restore('node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js')

  const manifest = JSON.parse(originals.get('node_modules/@deepseek-ai/dsh-web-app/package.json'))
  const webDeps = Object.keys(manifest.dependencies)
  const versionTarget = join(root, 'node_modules', webDeps.find(name => name !== '@deepseek-ai/dsh-web-app'), 'package.json')
  const versionOriginal = readFileSync(versionTarget, 'utf8')
  writeFileSync(versionTarget, versionOriginal.replace('"0.4.0-rc.1"', '"0.4.0-rc.0"'))
  const versionFailure = runVerifier(root, decisionsPath)
  assert.equal(versionFailure.status, 1)
  assert.ok(versionFailure.parsed.problems.some(problem => problem.includes('version mismatch')))
  writeFileSync(versionTarget, versionOriginal)

  const decisions = JSON.parse(readFileSync(decisionsPath, 'utf8'))
  const transitive = '@deepseek-ai/dsh-session'
  decisions.decisions[transitive] = { decision: 'UNREVIEWED', reason: 'test regression' }
  writeFileSync(decisionsPath, `${JSON.stringify(decisions, null, 2)}\n`)
  const closureFailure = runVerifier(root, decisionsPath)
  assert.equal(closureFailure.status, 1)
  assert.ok(closureFailure.parsed.problems.some(problem =>
    problem === `Transitive Web dependency is not KEEP: ${transitive} (UNREVIEWED).`))
  decisions.decisions[transitive] = {
    decision: 'KEEP',
    reason: 'KEEP (test fixture only): closure entry resolved for verifier negative tests.',
  }
  writeFileSync(decisionsPath, `${JSON.stringify(decisions, null, 2)}\n`)

  const restored = runVerifier(root, decisionsPath)
  assert.equal(restored.status, 0, restored.output)
  assert.equal(restored.parsed.status, 'PASS')
})
