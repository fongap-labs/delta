import { describe, expect, it } from 'vitest'
import { builtDeclarationPath, isFrozenUpgradeGuidePath } from './doc-typecheck-paths.ts'

describe('frozen upgrade-guide examples', () => {
  const changelog = [
    '# 升级指南',
    '',
    '## v0.2.1-alpha.1',
    '',
    '### 较早条目',
    '',
    '```ts',
    'const oldApi = true',
    '```',
    '',
    '## v0.2.1-rc.2',
    '',
    '### 当前条目',
    '',
    '```ts',
    'const currentApi = true',
    '```',
  ].join('\n')

  it('excludes code examples in earlier version sections', () => {
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/CHANGELOG.md', '0.2.1-rc.2', changelog, 8)).toBe(true)
    expect(isFrozenUpgradeGuidePath('docs\\upgrade-guide\\CHANGELOG.md', '0.2.1-rc.2', changelog, 8)).toBe(true)
  })

  it('keeps current version sections and non-guide documents subject to API checks', () => {
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/CHANGELOG.md', '0.2.1-rc.2', changelog, 16)).toBe(false)
    expect(isFrozenUpgradeGuidePath('docs/subsystems/subagent.md', '0.2.1-rc.2', changelog, 8)).toBe(false)
  })

  it('does not infer a version for malformed version sections', () => {
    const source = changelog.replace('## v0.2.1-rc.2', '## current')
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/CHANGELOG.md', '0.2.1-rc.2', source, 16)).toBe(false)
  })
})

describe('builtDeclarationPath', () => {
  it('maps package source directories and exact entry files to built declarations', () => {
    expect(builtDeclarationPath('./packages/*/*/src')).toBe('./packages/*/*/lib/types')
    expect(builtDeclarationPath('./packages/core/session/src/index.ts'))
      .toBe('./packages/core/session/lib/types/index.d.ts')
    expect(builtDeclarationPath('./packages/core/session/src/types.ts'))
      .toBe('./packages/core/session/lib/types/types.d.ts')
    expect(builtDeclarationPath('./packages/experimental/claude-code-mods/examples/*'))
      .toBe('./packages/experimental/claude-code-mods/examples/*')
  })

  it('rejects aliases without a supported source target', () => {
    expect(() => builtDeclarationPath('./packages/core/session/source/index.ts'))
      .toThrow('cannot map workspace source path')
  })
})
