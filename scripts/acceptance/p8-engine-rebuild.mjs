/**
 * P8 engine rebuild dry-run (R8.04 slice).
 *
 * Re-runs the locked engine validation and the runtime closure check, then
 * asserts that engine/lock.json is unchanged: rebuilding the current version
 * keeps the same pinned upstream version and manifest inputs.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const TSX = join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const LOCK = join(REPO_ROOT, 'engine', 'lock.json')
const digest = () => createHash('sha256').update(readFileSync(LOCK)).digest('hex')

const before = digest()
const lock = JSON.parse(readFileSync(LOCK, 'utf8'))
const steps = [
  ['engine-build', ['engine/build.ts', '--manifest']],
  ['runtime-closure', ['engine/closure.ts']],
]
const results = []
for (const [id, args] of steps) {
  const run = spawnSync(process.execPath, [TSX, ...args], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 600_000 })
  const ok = run.status === 0
  results.push({ id, ok })
  console.log(`p8-engine-rebuild: ${id} ${ok ? 'passed' : 'FAILED'}: ${(ok ? run.stdout : `${run.stdout ?? ''}${run.stderr ?? ''}`).trim().split('\n').at(-1)?.slice(0, 240)}`)
}
const after = digest()
const lockUnchanged = before === after
console.log(`p8-engine-rebuild: lock-unchanged ${lockUnchanged ? 'passed' : 'FAILED'}: ${String(lock.engine?.repository)} @ ${String(lock.engine?.version)}`)
const failed = results.filter(result => !result.ok)
console.log(`p8-engine-rebuild: ${results.length + 1 - failed.length - (lockUnchanged ? 0 : 1)}/${results.length + 1} checks passed`)
if (failed.length > 0 || !lockUnchanged) process.exitCode = 1
