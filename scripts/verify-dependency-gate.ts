/**
 * Dependency Gate: Detect circular dependencies in workspace peer dependencies.
 * Uses shared package-graph logic to validate no cycles exist.
 */
import { resolve } from 'node:path'
import { collectPackageGraph, type PackageGraphNode } from './package-graph.ts'

const root = resolve(import.meta.dirname, '..')

function main() {
  try {
    // GROUP_ORDER matches gen-module-graph.ts
    const GROUP_ORDER = [
      'util', 'llm', 'core', 'goal', 'bash', 'fs', 'skill', 'compact',
      'subagent', 'web', 'spill', 'timeout', 'todo', 'plan', 'cordis',
      'hooks', 'session-persistence', 'session-query', 'session-title', 'support',
      'acp', 'ui',
    ]
    const packages = collectPackageGraph(root, GROUP_ORDER, 'dependency-gate')

    // Check for cycles - the topoSort already surfaces cycles via sinkCycles
    // Build adjacency and run a simple cycle detection
    const byName = new Map(packages.map(pkg => [pkg.short, pkg]))
    const visiting = new Set<string>()
    const visited = new Set<string>()
    const cycles: string[][] = []

    function dfs(node: PackageGraphNode, path: string[]) {
      if (visiting.has(node.short)) {
        // Found a cycle
        const cycleStart = path.indexOf(node.short)
        if (cycleStart >= 0) {
          cycles.push([...path.slice(cycleStart), node.short])
        }
        return
      }
      if (visited.has(node.short)) return
      visiting.add(node.short)
      path.push(node.short)
      for (const depName of node.deps) {
        const dep = byName.get(depName)
        if (dep) dfs(dep, path)
      }
      path.pop()
      visiting.delete(node.short)
      visited.add(node.short)
    }

    for (const pkg of packages) {
      if (!visited.has(pkg.short)) dfs(pkg, [])
    }

    if (cycles.length > 0) {
      console.error('dependency-gate: circular dependencies detected:')
      for (const cycle of cycles) {
        console.error('  ' + cycle.join(' -> '))
      }
      process.exit(1)
    }

    console.log('dependency-gate: no circular dependencies in ' + packages.length + ' packages.')
  } catch (error) {
    console.error('dependency-gate: ' + (error instanceof Error ? error.message : String(error)))
    process.exit(1)
  }
}

main()
