/**
 * Shared workspace-package graph discovery and Mermaid identifier helpers for
 * the generated module graph and relationship-diagram generators. Each caller
 * supplies its own group ordering because the documents use different visual
 * priorities; manifest parsing and dependency-safe ordering have one owner.
 */

import { globSync, readFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

const SCOPE = '@deepseek-ai/dsh-'

/** One harness package and its in-repo peer-dependency edges. */
export interface PackageGraphNode {
  /** Package name with the `@deepseek-ai/dsh-` prefix removed. */
  short: string
  /** Full npm package name. */
  name: string
  /** Package group from `packages/<group>/<pkg>`. */
  group: string
  /** Repo-relative package directory. */
  rel: string
  /** Short names of in-repo peer dependencies, sorted. */
  deps: string[]
}

/**
 * Read every harness package manifest and return dependency-first graph nodes.
 * @param root - absolute repository root.
 * @param groupOrder - caller-specific tiebreak order for packages in the same dependency layer.
 * @param gate - command name used in structural error messages.
 * @returns package nodes ordered after their in-repo dependencies, except for
 *   stable back edges inside a dependency cycle.
 */
export function collectPackageGraph(root: string, groupOrder: readonly string[], gate: string): PackageGraphNode[] {
  const packages: PackageGraphNode[] = []
  for (const rel of globSync('packages/*/*/package.json', { cwd: root }).map(path => path.split(sep).join('/')).sort()) {
    const json = JSON.parse(readFileSync(resolve(root, rel), 'utf8')) as {
      name: string
      peerDependencies?: Record<string, string>
    }
    if (!json.name.startsWith(SCOPE)) continue
    const [, group, leaf] = rel.split('/')
    if (group === undefined || leaf === undefined) throw new Error(`${gate}: unexpected package path ${rel}`)
    const deps = Object.keys(json.peerDependencies ?? {})
      .filter(dep => dep.startsWith(SCOPE))
      .map(dep => dep.slice(SCOPE.length))
      .sort()
    packages.push({
      short: json.name.slice(SCOPE.length),
      name: json.name,
      group,
      rel: dirname(rel),
      deps,
    })
  }
  return topoSort(packages, groupOrder, gate)
}

function topoSort(packages: PackageGraphNode[], groupOrder: readonly string[], gate: string): PackageGraphNode[] {
  const byName = new Map(packages.map(pkg => [pkg.short, pkg]))
  for (const pkg of packages) {
    for (const dependency of pkg.deps) {
      if (!byName.has(dependency)) {
        throw new Error(`${gate}: ${pkg.name} references missing in-repo peer ${SCOPE}${dependency}`)
      }
    }
  }
  const remaining = new Map(byName)
  const placed = new Set<string>()
  const out: PackageGraphNode[] = []
  while (remaining.size > 0) {
    let ready = [...remaining.values()]
      .filter(pkg => pkg.deps.every(dep => placed.has(dep)))
      .sort((a, b) => comparePackages(a, b, groupOrder))
    if (ready.length === 0) {
      const cycle = sinkCycles(remaining)
        .map(component => component.sort((a, b) => comparePackages(a, b, groupOrder)))
        .sort((a, b) => comparePackages(a[0], b[0], groupOrder))[0]
      if (cycle === undefined) throw new Error(`${gate}: could not order package dependency graph`)
      ready = cycle
    }
    for (const pkg of ready) {
      out.push(pkg)
      placed.add(pkg.short)
      remaining.delete(pkg.short)
    }
  }
  return out
}

type PackageGraphComponent = [PackageGraphNode, ...PackageGraphNode[]]

function sinkCycles(remaining: ReadonlyMap<string, PackageGraphNode>): PackageGraphComponent[] {
  let nextIndex = 0
  const indices = new Map<string, number>()
  const lowLinks = new Map<string, number>()
  const stack: PackageGraphNode[] = []
  const stacked = new Set<string>()
  const components: PackageGraphComponent[] = []

  const visit = (pkg: PackageGraphNode): void => {
    const index = nextIndex
    nextIndex += 1
    indices.set(pkg.short, index)
    lowLinks.set(pkg.short, index)
    stack.push(pkg)
    stacked.add(pkg.short)
    for (const dependency of pkg.deps) {
      const target = remaining.get(dependency)
      if (target === undefined) continue
      if (!indices.has(target.short)) {
        visit(target)
        lowLinks.set(pkg.short, Math.min(requiredValue(lowLinks, pkg.short), requiredValue(lowLinks, target.short)))
      } else if (stacked.has(target.short)) {
        lowLinks.set(pkg.short, Math.min(requiredValue(lowLinks, pkg.short), requiredValue(indices, target.short)))
      }
    }
    if (lowLinks.get(pkg.short) !== indices.get(pkg.short)) return
    const first = stack.pop()
    if (first === undefined) throw new Error('package graph traversal lost its active component')
    stacked.delete(first.short)
    const component: PackageGraphComponent = [first]
    let member = first
    while (member !== pkg) {
      const next = stack.pop()
      if (next === undefined) throw new Error('package graph traversal lost its active component')
      stacked.delete(next.short)
      component.push(next)
      member = next
    }
    components.push(component)
  }

  for (const pkg of remaining.values()) {
    if (!indices.has(pkg.short)) visit(pkg)
  }
  return components.filter((component) => {
    const names = new Set(component.map(pkg => pkg.short))
    const first = component[0]
    const cyclic = component.length > 1 || first.deps.includes(first.short)
    return cyclic && component.every(pkg => pkg.deps.every(dep => !remaining.has(dep) || names.has(dep)))
  })
}

function requiredValue<K, V>(values: ReadonlyMap<K, V>, key: K): V {
  const value = values.get(key)
  if (value === undefined) throw new Error('package graph traversal lost an indexed node')
  return value
}

function comparePackages(a: PackageGraphNode, b: PackageGraphNode, groupOrder: readonly string[]): number {
  const groupA = groupOrder.indexOf(a.group)
  const groupB = groupOrder.indexOf(b.group)
  const normA = groupA === -1 ? Number.MAX_SAFE_INTEGER : groupA
  const normB = groupB === -1 ? Number.MAX_SAFE_INTEGER : groupB
  return normA - normB || a.group.localeCompare(b.group) || a.short.localeCompare(b.short)
}

/** Manifest fields that can form an internal runtime dependency edge. */
const RUNTIME_DEPENDENCY_SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies'] as const

/** Minimal workspace manifest shape needed by the runtime dependency graph. */
export interface WorkspaceManifestEntry {
  /** Repository-relative package directory. */
  dir: string
  manifest: {
    name?: string
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
  }
}

/** One workspace package and its in-workspace runtime dependency edges. */
export interface WorkspaceRuntimeNode {
  /** Workspace package name. */
  name: string
  /** Repository-relative package directory. */
  rel: string
  /** In-workspace runtime dependencies, sorted. */
  deps: string[]
}

/**
 * Build the internal runtime dependency graph for every named workspace package.
 * devDependencies stay out because test-only edges legitimately form cycles.
 * @param manifests - Workspace members discovered from pnpm-workspace.yaml.
 * @returns Nodes sorted by package name, each with sorted internal dependency names.
 */
export function collectWorkspaceRuntimeGraph(manifests: readonly WorkspaceManifestEntry[]): WorkspaceRuntimeNode[] {
  const names = new Set(manifests.flatMap(entry => entry.manifest.name === undefined ? [] : [entry.manifest.name]))
  return manifests
    .flatMap(entry => entry.manifest.name === undefined ? [] : [{
      name: entry.manifest.name,
      rel: entry.dir,
      deps: [...new Set(RUNTIME_DEPENDENCY_SECTIONS.flatMap(section => Object.keys(entry.manifest[section] ?? {})))]
        .filter(dependency => names.has(dependency))
        .sort(),
    }])
    .sort((left, right) => left.name.localeCompare(right.name))
}

/** One strongly connected component that contains a dependency cycle. */
export interface DependencyCycle {
  /** Sorted package names in the component. */
  packages: string[]
  /** Sorted `from -> to` edges inside the component. */
  edges: string[]
}

/**
 * Find every cyclic strongly connected component of a workspace dependency graph.
 * @param nodes - Workspace runtime nodes.
 * @returns Cyclic components sorted by first package name, each with its exact internal edges.
 */
export function findDependencyCycles(nodes: readonly WorkspaceRuntimeNode[]): DependencyCycle[] {
  const byName = new Map(nodes.map(node => [node.name, node]))
  const indices = new Map<string, number>()
  const lowLinks = new Map<string, number>()
  const stack: string[] = []
  const stacked = new Set<string>()
  const components: string[][] = []
  let nextIndex = 0

  const visit = (name: string): void => {
    indices.set(name, nextIndex)
    lowLinks.set(name, nextIndex)
    nextIndex += 1
    stack.push(name)
    stacked.add(name)
    for (const dependency of byName.get(name)?.deps ?? []) {
      if (!byName.has(dependency)) continue
      if (!indices.has(dependency)) {
        visit(dependency)
        lowLinks.set(name, Math.min(requiredValue(lowLinks, name), requiredValue(lowLinks, dependency)))
      } else if (stacked.has(dependency)) {
        lowLinks.set(name, Math.min(requiredValue(lowLinks, name), requiredValue(indices, dependency)))
      }
    }
    if (lowLinks.get(name) !== indices.get(name)) return
    const component: string[] = []
    let member: string | undefined
    do {
      member = stack.pop()
      if (member === undefined) throw new Error('dependency graph traversal lost its active component')
      stacked.delete(member)
      component.push(member)
    } while (member !== name)
    components.push(component)
  }

  for (const node of nodes) if (!indices.has(node.name)) visit(node.name)
  return components
    .map(packages => [...packages].sort())
    .filter(packages => packages.length > 1
      || (packages[0] !== undefined && byName.get(packages[0])?.deps.includes(packages[0]) === true))
    .map((packages) => {
      const members = new Set(packages)
      return {
        packages,
        edges: packages.flatMap(from => (byName.get(from)?.deps ?? [])
          .filter(to => members.has(to))
          .map(to => `${from} -> ${to}`)).sort(),
      }
    })
    .sort((left, right) => (left.packages[0] ?? '').localeCompare(right.packages[0] ?? ''))
}

/** Stable Mermaid id for a graph value. */
export function graphNodeId(prefix: string, value: string): string {
  return `${prefix}_${value.replace(/[^a-zA-Z0-9_]/g, '_')}`
}

/** Escape a value embedded in a quoted Mermaid label. */
export function escapeMermaidLabel(value: string): string {
  return value.replace(/[\\"]/g, match => `\\${match}`)
}
