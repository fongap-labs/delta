/**
 * R-A10 data compatibility: a claim recorded by the pre-split Memory plugin
 * (delta_research v1) still parses under the Research plugin's schema.
 */
import { describe, expect, it } from 'vitest'
import { researchClaimSchema } from '../src/research.ts'

/** One claim exactly as the pre-split delta_research domain stored it. */
const legacyClaim = {
  id: 'claim-1',
  workspaceId: 'ws-a',
  statement: 'The build is reproducible.',
  kind: 'fact' as const,
  sources: [{ url: 'https://example.invalid/source', title: 'Source', accessedAt: 1 }],
  corroborated: false,
  createdAt: 1,
  updatedAt: 2,
}

describe('Research data compatibility', () => {
  it('accepts a claim recorded before the split', () => {
    expect(researchClaimSchema.parse(legacyClaim)).toEqual(legacyClaim)
  })

  it('rejects a claim outside the recorded version-1 shape', () => {
    expect(() => researchClaimSchema.parse({ ...legacyClaim, kind: 'rumor' })).toThrow()
  })
})
