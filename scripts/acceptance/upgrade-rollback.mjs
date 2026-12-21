/**
 * P8 upgrade and rollback acceptance (first slice).
 *
 * Reuses the repository's existing upgrade evidence instead of re-implementing
 * it: the upgrade-guide gate verifies every maintained guide against the
 * current API, and the session format migration suite proves that persisted
 * v3 sessions are read and rewritten as v4 without losing content. A real
 * backup/restore drill on a live home and the network/permission boundary
 * matrix are added by later slices.
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const TSX = `${REPO_ROOT}node_modules/tsx/dist/cli.mjs`.replace(/\\/gu, '/')
const VITEST = `${REPO_ROOT}node_modules/vitest/vitest.mjs`.replace(/\\/gu, '/')

const steps = [
  {
    id: 'upgrade-guides',
    args: [TSX, 'scripts/verify-upgrade-guides.ts'],
  },
  {
    id: 'session-migration',
    args: [VITEST, 'run', 'packages/session/session-format-v3-to-v4', '--reporter=dot'],
  },
]

let failed = 0
for (const step of steps) {
  const result = spawnSync(process.execPath, step.args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10 * 60 * 1000 })
  const ok = result.status === 0
  if (!ok) failed += 1
  console.log(`upgrade-rollback: ${step.id} ${ok ? 'passed' : 'failed'}`)
  if (!ok) console.log(`${(result.stdout ?? '').slice(-800)}${(result.stderr ?? '').slice(-800)}`)
}
console.log(`upgrade-rollback: ${steps.length - failed}/${steps.length} passed`)
if (failed > 0) process.exitCode = 1
