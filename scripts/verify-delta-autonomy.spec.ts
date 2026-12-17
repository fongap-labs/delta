import { describe, expect, it } from 'vitest'
import {
  auditDeltaAutonomy,
  buildInventory,
  classifyWorkspacePackage,
  findUpstreamUserAgent,
  isAllowedNetworkServiceReference,
  isAllowedWorkspaceDependencyRange,
} from './verify-delta-autonomy.ts'

describe('Delta product autonomy gate', () => {
  it('classifies retained technology, Delta-owned code and compatibility packages explicitly', () => {
    expect(classifyWorkspacePackage('vendor/cordis', '@deepseek-ai/cordis')).toBe('retained-mature-technology')
    expect(classifyWorkspacePackage('packages/delta/memory', '@delta/memory')).toBe('delta-owned-capability')
    expect(classifyWorkspacePackage('apps/web', '@deepseek-ai/dsh-web-frontend')).toBe('delta-owned-product')
    expect(classifyWorkspacePackage('packages/account/deepseek-account', '@deepseek-ai/dsh-deepseek-account'))
      .toBe('optional-integration-or-compatibility')
    expect(classifyWorkspacePackage('packages/core/agent-loop', '@deepseek-ai/dsh-agent-loop'))
      .toBe('delta-managed-runtime-and-capability-source')
  })

  it('requires DSH packages to resolve from the workspace instead of live upstream downloads', () => {
    expect(isAllowedWorkspaceDependencyRange('@deepseek-ai/dsh-agent', 'workspace:*')).toBe(true)
    expect(isAllowedWorkspaceDependencyRange('@deepseek-ai/dsh-agent', 'workspace:~')).toBe(true)
    expect(isAllowedWorkspaceDependencyRange('@deepseek-ai/dsh-agent', '^0.2.0')).toBe(false)
    expect(isAllowedWorkspaceDependencyRange('@deepseek-ai/dsh-agent', 'git+https://github.com/deepseek-ai/deepseek-harness')).toBe(false)
  })

  it('confines upstream product-service origins to the optional compatibility boundary', () => {
    expect(isAllowedNetworkServiceReference('packages/account/deepseek-account/src/index.ts')).toBe(true)
    expect(isAllowedNetworkServiceReference('packages/core/agent/src/index.ts')).toBe(false)
    expect(isAllowedNetworkServiceReference('apps/desktop/src/update-coordinator.ts')).toBe(false)
  })

  it('detects upstream product identity in User-Agent values without rejecting Delta or package names', () => {
    expect(findUpstreamUserAgent("const USER_AGENT = 'deepseek-harness/0.0.1'")).toBe('deepseek-harness/0.0.1')
    expect(findUpstreamUserAgent("const headers = { 'user-agent': 'deepseek-harness/0.0.1' }")).toBe('deepseek-harness/0.0.1')
    expect(findUpstreamUserAgent("const USER_AGENT = 'delta/1.0.0 (+https://github.com/fongap-labs/delta)'")).toBeUndefined()
    expect(findUpstreamUserAgent("import type {} from '@deepseek-ai/dsh-web'")).toBeUndefined()
  })

  it('audits the repository with zero autonomy violations and a current dependency inventory', () => {
    const result = auditDeltaAutonomy()
    expect(result.violations).toEqual([])
    expect(result.packages).toBeGreaterThan(300)
    expect(buildInventory()).toEqual(result.inventory)
    expect(result.inventory.sourceRecord).toEqual({
      upstreamLock: 'upstream.lock.json',
      strategy: 'selective-absorption',
      buildRequiresLiveUpstream: false,
    })
    expect(result.inventory.classificationCounts['delta-owned-capability']).toBeGreaterThanOrEqual(6)
  })
})
