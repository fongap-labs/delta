import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { renderModuleGraph } from './gen-module-graph.ts'
import { collectPackageGraph, collectWorkspaceRuntimeGraph, findDependencyCycles } from './package-graph.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(packages: Readonly<Record<string, readonly string[]>>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-package-graph-'))
  roots.push(root)
  for (const [name, dependencies] of Object.entries(packages)) {
    const directory = join(root, 'packages', 'client', name)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'package.json'), `${JSON.stringify({
      name: `@deepseek-ai/dsh-${name}`,
      peerDependencies: Object.fromEntries(dependencies.map(dependency => [
        `@deepseek-ai/dsh-${dependency}`,
        'workspace:^',
      ])),
    }, null, 2)}\n`)
  }
  return root
}

describe('collectPackageGraph', () => {
  it('orders packages after their dependencies', () => {
    const root = fixture({ application: ['feature'], feature: ['foundation'], foundation: [] })

    expect(collectPackageGraph(root, ['client'], 'fixture').map(pkg => pkg.short))
      .toEqual(['foundation', 'feature', 'application'])
  })

  it('keeps a dependency cycle together and before its consumers', () => {
    const root = fixture({ consumer: ['left'], left: ['right'], right: ['left'], foundation: [] })

    expect(collectPackageGraph(root, ['client'], 'fixture').map(pkg => pkg.short))
      .toEqual(['foundation', 'left', 'right', 'consumer'])
  })

  it('rejects a missing in-repo peer', () => {
    const root = fixture({ consumer: ['missing'] })

    expect(() => collectPackageGraph(root, ['client'], 'fixture'))
      .toThrow('fixture: @deepseek-ai/dsh-consumer references missing in-repo peer @deepseek-ai/dsh-missing')
  })
})

describe('collectWorkspaceRuntimeGraph', () => {
  it('keeps internal runtime edges and drops external and dev-only ones', () => {
    const manifests = [
      {
        dir: 'packages/core/consumer',
        manifest: {
          name: 'consumer',
          dependencies: { provider: 'workspace:*', external: '^1.0.0' },
          optionalDependencies: { optional: 'workspace:*' },
          peerDependencies: { peer: 'workspace:^' },
          devDependencies: { dev: 'workspace:*' },
        },
      },
      { dir: 'packages/core/provider', manifest: { name: 'provider' } },
      { dir: 'packages/core/optional', manifest: { name: 'optional' } },
      { dir: 'packages/core/peer', manifest: { name: 'peer' } },
      { dir: 'packages/core/dev', manifest: { name: 'dev' } },
    ]

    expect(collectWorkspaceRuntimeGraph(manifests)).toEqual([
      { name: 'consumer', rel: 'packages/core/consumer', deps: ['optional', 'peer', 'provider'] },
      { name: 'dev', rel: 'packages/core/dev', deps: [] },
      { name: 'optional', rel: 'packages/core/optional', deps: [] },
      { name: 'peer', rel: 'packages/core/peer', deps: [] },
      { name: 'provider', rel: 'packages/core/provider', deps: [] },
    ])
  })
})

describe('findDependencyCycles', () => {
  function node(name: string, deps: string[]) {
    return { name, rel: `packages/${name}`, deps }
  }

  it('returns nothing for an acyclic graph', () => {
    expect(findDependencyCycles([
      node('application', ['feature']),
      node('feature', ['foundation']),
      node('foundation', []),
    ])).toEqual([])
  })

  it('reports a multi-package cycle with its exact internal edges', () => {
    expect(findDependencyCycles([node('left', ['right']), node('right', ['left']), node('outside', [])]))
      .toEqual([{ packages: ['left', 'right'], edges: ['left -> right', 'right -> left'] }])
  })

  it('reports a self dependency', () => {
    expect(findDependencyCycles([node('loop', ['loop'])]))
      .toEqual([{ packages: ['loop'], edges: ['loop -> loop'] }])
  })

  it('separates independent cycles deterministically', () => {
    const cycles = findDependencyCycles([node('b', ['a']), node('a', ['b']), node('y', ['x']), node('x', ['y'])])

    expect(cycles.map(cycle => cycle.packages.join(','))).toEqual(['a,b', 'x,y'])
  })
})

describe('renderModuleGraph', () => {
  it('renders the peer graph with Chinese documentation labels', () => {
    const packages = [
      { short: 'provider', name: '@deepseek-ai/dsh-provider', group: 'core', rel: 'packages/core/provider', deps: [] },
      { short: 'consumer', name: '@deepseek-ai/dsh-consumer', group: 'core', rel: 'packages/core/consumer', deps: ['provider'] },
    ]

    const output = renderModuleGraph(packages)

    expect(output).toContain('# 共享实例依赖关系图')
    expect(output).not.toContain('[English]')
    expect(output).toContain('pkg_consumer --> pkg_provider')
    expect(output).toContain('| [`consumer`](../packages/core/consumer) | `core` | [`provider`](../packages/core/provider) |')
  })
})
