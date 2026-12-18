/** The dependency gate pins the documented Cordis ring by exact membership and edges. */

import { describe, expect, it } from 'vitest'
import { ALLOWED_RUNTIME_CYCLES, isAllowedRuntimeCycle } from './verify-dependency-gate.ts'

const allowed = ALLOWED_RUNTIME_CYCLES[0]
if (allowed === undefined) throw new Error('the dependency gate must pin one compatibility ring')

describe('isAllowedRuntimeCycle', () => {
  it('accepts the pinned Cordis compatibility ring', () => {
    expect(isAllowedRuntimeCycle(allowed)).toBe(true)
  })

  it('rejects an extra package in the component', () => {
    expect(isAllowedRuntimeCycle({
      packages: [...allowed.packages, '@deepseek-ai/cordis-plugin-group'].sort(),
      edges: allowed.edges,
    })).toBe(false)
  })

  it('rejects an extra edge between the same packages', () => {
    expect(isAllowedRuntimeCycle({
      packages: allowed.packages,
      edges: [...allowed.edges, '@deepseek-ai/cordis-plugin-loader -> @deepseek-ai/cordis-plugin-include'].sort(),
    })).toBe(false)
  })

  it('rejects an unrelated cycle', () => {
    expect(isAllowedRuntimeCycle({ packages: ['alpha', 'beta'], edges: ['alpha -> beta', 'beta -> alpha'] })).toBe(false)
  })
})
