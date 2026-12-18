/**
 * Contract Gate: keep the public agent-engine seam free of engine-private types.
 *
 * The public contract package (`@deepseek-ai/dsh-agent`) is what consumers
 * program against. The concrete engine depends on the contract; the contract
 * must never depend on the engine or on its private executor/loader packages.
 * A real engine implementation must consume the exported factory contract.
 *
 * Run `pnpm exec tsx scripts/verify-engine-contract.ts --self-test` to exercise
 * the violating case and confirm the gate can locate it.
 */
import { globSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

/** Packages that belong to one concrete engine implementation, not to the seam. */
export const ENGINE_PRIVATE_PACKAGES = Object.freeze([
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/dsh-tool-executor-native',
  '@deepseek-ai/dsh-tool-executor-ptc',
  '@deepseek-ai/cordis-plugin-loader',
])

/** Public contract package the engine and consumers both depend on. */
export const CONTRACT_PACKAGE = '@deepseek-ai/dsh-agent'

/** The concrete Agent Loop package that generic capabilities must not import. */
export const ENGINE_LOOP_PACKAGE = '@deepseek-ai/dsh-agent-loop'

/** Production source prefixes allowed to import the engine loop directly. */
const ENGINE_OWNED_PREFIXES = ['packages/core/agent-loop/', 'packages/test-support/']

/** Minimal parsed inputs needed to check the contract boundary. */
export interface ContractInputs {
  readonly contractManifest: Record<string, unknown>
  readonly contractSources: ReadonlyMap<string, string>
  readonly engineManifest: Record<string, unknown>
  readonly engineSource: string
  readonly productionSources: ReadonlyMap<string, string>
}

/** Collect dependency names from every manifest section that affects resolution. */
function declaredDependencies(manifest: Record<string, unknown>): string[] {
  return ['dependencies', 'peerDependencies', 'devDependencies'].flatMap((section) => {
    const value = manifest[section]
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return []
    return Object.keys(value)
  })
}

/** Extract module specifiers from static and dynamic import syntax. */
function importedSpecifiers(source: string): string[] {
  const pattern = /(?:from\s*|import\s*\(\s*|import\s+)(['"])([^'"]+)\1/g
  return [...source.matchAll(pattern)].flatMap((match) => {
    const specifier = match[2]
    return specifier === undefined ? [] : [specifier]
  })
}

/**
 * Report every contract-boundary violation.
 * @param inputs - manifests and sources to inspect
 * @returns locatable violation messages, empty when the boundary holds
 */
export function findContractViolations(inputs: ContractInputs): string[] {
  const violations: string[] = []
  const contractDeps = declaredDependencies(inputs.contractManifest)
  for (const name of contractDeps) {
    if (ENGINE_PRIVATE_PACKAGES.includes(name)) {
      violations.push(`contract manifest depends on engine-private package ${name}`)
    }
  }
  for (const [file, source] of inputs.contractSources) {
    for (const specifier of importedSpecifiers(source)) {
      if (ENGINE_PRIVATE_PACKAGES.includes(specifier)) {
        violations.push(`${file} imports engine-private package ${specifier}`)
      }
    }
  }
  if (!declaredDependencies(inputs.engineManifest).includes(CONTRACT_PACKAGE)) {
    violations.push('engine manifest does not depend on the public contract package')
  }
  if (!inputs.engineSource.includes('AgentFactory')) {
    violations.push('engine implementation does not consume the exported AgentFactory contract')
  }
  for (const [file, source] of inputs.productionSources) {
    if (ENGINE_OWNED_PREFIXES.some(prefix => file.startsWith(prefix))) continue
    for (const specifier of importedSpecifiers(source)) {
      if (specifier === ENGINE_LOOP_PACKAGE || specifier.startsWith(`${ENGINE_LOOP_PACKAGE}/`)) {
        violations.push(`${file} imports engine loop ${specifier}`)
      }
    }
  }
  return violations
}

/** Read every production source of the package tier, keyed by repo-relative path. */
function readProductionSources(): Map<string, string> {
  const sources = new Map<string, string>()
  for (const file of globSync('packages/*/*/src/**/*.{ts,tsx,mts}', { cwd: root })
    .map(path => path.replaceAll('\\', '/'))
    .sort()) {
    sources.set(file, readFileSync(join(root, file), 'utf8'))
  }
  return sources
}

/** Read all TypeScript sources below one directory, keyed by repo-relative path. */
function readSources(relativeDir: string): Map<string, string> {
  const sources = new Map<string, string>()
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) walk(absolute)
      else if (entry.isFile() && entry.name.endsWith('.ts')) {
        sources.set(absolute.slice(root.length + 1).replace(/\\/g, '/'), readFileSync(absolute, 'utf8'))
      }
    }
  }
  walk(join(root, relativeDir))
  return sources
}

/** Read the real manifests and sources from the repository. */
function readRealInputs(): ContractInputs {
  const readManifest = (relative: string): Record<string, unknown> =>
    JSON.parse(readFileSync(join(root, relative), 'utf8')) as Record<string, unknown>
  return {
    contractManifest: readManifest('packages/core/agent/package.json'),
    contractSources: readSources('packages/core/agent/src'),
    engineManifest: readManifest('packages/core/agent-loop/package.json'),
    engineSource: readFileSync(join(root, 'packages/core/agent-loop/src/index.ts'), 'utf8'),
    productionSources: readProductionSources(),
  }
}

/** Prove the gate rejects a fabricated violation instead of always passing. */
function selfTest(): void {
  const real = findContractViolations(readRealInputs())
  if (real.length > 0) throw new Error(`real contract boundary reported violations: ${real.join('; ')}`)
  const violating: ContractInputs = {
    contractManifest: { dependencies: { '@deepseek-ai/dsh-agent-loop': 'workspace:*' } },
    contractSources: new Map([['packages/core/agent/src/leak.ts', "import AgentLoop from '@deepseek-ai/dsh-agent-loop'"]]),
    engineManifest: {},
    engineSource: 'export default function loop() {}',
    productionSources: new Map([['packages/core/tools/src/leak.ts', "import AgentLoop from '@deepseek-ai/dsh-agent-loop'"]]),
  }
  const detected = findContractViolations(violating)
  const expected = [
    'contract manifest depends on engine-private package',
    'imports engine-private package',
    'engine manifest does not depend on the public contract',
    'does not consume the exported AgentFactory',
    'packages/core/tools/src/leak.ts imports engine loop',
  ]
  for (const phrase of expected) {
    if (!detected.some(violation => violation.includes(phrase))) {
      throw new Error(`self-test did not detect: ${phrase}; got ${detected.join('; ')}`)
    }
  }
  console.log('engine-contract-gate: self-test detected all five fabricated violations.')
}

function main(): void {
  if (process.argv.includes('--self-test')) {
    selfTest()
    return
  }
  const inputs = readRealInputs()
  const violations = findContractViolations(inputs)
  if (violations.length > 0) {
    console.error('engine-contract-gate: violations found:')
    for (const violation of violations) console.error(`  ${violation}`)
    process.exit(1)
  }
  console.log(`engine-contract-gate: public seam is independent of engine-private types across ${String(inputs.productionSources.size)} production sources.`)
}

main()
