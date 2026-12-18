/**
 * Dependency Gate: detect cycles in the workspace runtime dependency graph.
 * Runtime edges are dependencies, optionalDependencies and peerDependencies;
 * the documented Cordis compatibility ring is the only allowed cycle.
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readWorkspaceManifests } from './check-workspace-constraints.ts'
import {
  collectPackageGraph,
  collectWorkspaceRuntimeGraph,
  findDependencyCycles,
  type DependencyCycle,
} from './package-graph.ts'

// GROUP_ORDER matches gen-module-graph.ts
const GROUP_ORDER = [
  'util', 'llm', 'core', 'goal', 'bash', 'fs', 'skill', 'compact',
  'subagent', 'web', 'spill', 'timeout', 'todo', 'plan', 'cordis',
  'hooks', 'session-persistence', 'session-query', 'session-title', 'support',
  'acp', 'ui',
]

/**
 * The documented Cordis compatibility peer ring. Exact packages and edges are
 * pinned, so an additional member or an additional edge inside the component
 * still fails the gate.
 */
export const ALLOWED_RUNTIME_CYCLES: readonly DependencyCycle[] = [{
  packages: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/cordis-plugin-include',
    '@deepseek-ai/cordis-plugin-loader',
  ],
  edges: [
    '@deepseek-ai/cordis -> @deepseek-ai/cordis-plugin-include',
    '@deepseek-ai/cordis -> @deepseek-ai/cordis-plugin-loader',
    '@deepseek-ai/cordis-plugin-include -> @deepseek-ai/cordis',
    '@deepseek-ai/cordis-plugin-include -> @deepseek-ai/cordis-plugin-loader',
    '@deepseek-ai/cordis-plugin-loader -> @deepseek-ai/cordis',
  ],
}]

/**
 * Whether a runtime cycle is exactly one of the pinned compatibility rings.
 * @param cycle - detected strongly connected component.
 * @returns true only when packages and edges both match an allowed signature.
 */
export function isAllowedRuntimeCycle(cycle: DependencyCycle): boolean {
  return ALLOWED_RUNTIME_CYCLES.some(allowed =>
    allowed.packages.join('\n') === cycle.packages.join('\n')
    && allowed.edges.join('\n') === cycle.edges.join('\n'))
}

/**
 * Verify the module-graph peer graph and the full workspace runtime graph.
 * @param root - repository root.
 * @returns every failure, empty when the gate passes.
 */
export function verifyDependencyGate(root: string): string[] {
  try {
    // Validates in-repo peer references and dependency-first ordering used by the module graph.
    collectPackageGraph(root, GROUP_ORDER, 'dependency-gate')
  } catch (error) {
    return [`dependency-gate: ${error instanceof Error ? error.message : String(error)}`]
  }
  const failures: string[] = []
  for (const cycle of findDependencyCycles(collectWorkspaceRuntimeGraph(readWorkspaceManifests(root)))) {
    if (isAllowedRuntimeCycle(cycle)) continue
    failures.push(`dependency-gate: unexpected runtime dependency cycle: ${cycle.edges.join(', ')}`)
  }
  return failures
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const failures = verifyDependencyGate(resolve(import.meta.dirname, '..'))
  for (const failure of failures) console.error(failure)
  if (failures.length > 0) process.exitCode = 1
  else console.log('dependency-gate: no circular dependencies in the workspace runtime graph.')
}
