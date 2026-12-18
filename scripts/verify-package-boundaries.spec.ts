/** Package boundary gate: production imports must stay inside the owning package or use public entry points. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findBoundaryViolations } from './verify-package-boundaries.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-package-boundaries-'))
  roots.push(root)
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), content)
  }
  return root
}

describe('findBoundaryViolations', () => {
  it('flags relative escapes and private source subpaths in production sources', () => {
    const root = fixture({
      'packages/core/owner/src/index.ts': "import { target } from '../../../other/target/src/index.ts'\nexport const value = target\n",
      'packages/core/owner/src/local.ts': "import { local } from './local-helper.ts'\nexport const value = local\n",
      'packages/core/owner/src/local-helper.ts': 'export const local = 1\n',
      'packages/core/owner/src/public.ts': "import type { Shape } from '@deepseek-ai/dsh-target/types'\nexport type Alias = Shape\n",
      'packages/core/owner/src/private.ts': "import { internals } from '@deepseek-ai/dsh-target/src/index.ts'\nexport const value = internals\n",
      'packages/core/other/target/src/index.ts': 'export const target = 1\nexport const internals = 2\n',
    })

    expect(findBoundaryViolations(root)).toEqual([
      {
        file: 'packages/core/owner/src/index.ts',
        line: 1,
        specifier: '../../../other/target/src/index.ts',
      },
      {
        file: 'packages/core/owner/src/private.ts',
        line: 1,
        specifier: '@deepseek-ai/dsh-target/src/index.ts',
      },
    ])
  })

  it('ignores tests, fixtures and the test-support tier', () => {
    const root = fixture({
      'packages/core/owner/tests/leak.spec.ts': "import '../../../other/target/src/index.ts'\n",
      'packages/core/owner/src/fixtures/leak.ts': "import '../../../../other/target/src/index.ts'\n",
      'packages/test-support/support/src/index.ts': "import '@deepseek-ai/dsh-target/src/index.ts'\n",
      'packages/core/other/target/src/index.ts': 'export const target = 1\n',
    })

    expect(findBoundaryViolations(root)).toEqual([])
  })
})
