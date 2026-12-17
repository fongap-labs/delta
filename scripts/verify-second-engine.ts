/**
 * Second real Agent engine acceptance (G10.06).
 *
 * Proves that a second, real Agent engine — distinct from the in-process
 * deterministic test engine — is available and can complete a controlled task
 * through an authorized model. This is an on-demand acceptance, not a regular
 * CI gate: it needs an installed, authenticated engine on the runner.
 *
 * The public engine contract must stay independent of engine-private types
 * (verified by verify-engine-contract.ts); this script only proves that a real
 * engine can be driven end to end and returns a verifiable answer.
 *
 * Run with an explicit executable, e.g.:
 *   DSH_SECOND_ENGINE_BIN="C:/.../codex.cmd" tsx scripts/verify-second-engine.ts
 * @module scripts/verify-second-engine
 */
import { spawnSync } from 'node:child_process'

/** Marker the real engine must echo to prove it actually ran the prompt. */
const ACCEPTANCE_MARKER = 'DELTA_SECOND_ENGINE_OK'

/** Prompt sent to the authorized real engine. */
const PROMPT = `Reply with exactly this token and nothing else: ${ACCEPTANCE_MARKER}`

function main(): void {
  const executable = process.env.DSH_SECOND_ENGINE_BIN
  if (executable === undefined || executable.trim() === '') {
    console.error('second-engine: DSH_SECOND_ENGINE_BIN must name an installed real engine CLI')
    process.exit(2)
  }
  const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', PROMPT]
  // Windows CLI shims are .cmd scripts that need a shell; POSIX binaries do not.
  const needsShell = /\.cmd$/i.test(executable)
  // With a shell, quote the prompt so its spaces stay one argument.
  const shellArgs = needsShell ? [...args.slice(0, -1), `"${PROMPT}"`] : args
  const run = spawnSync(executable, shellArgs, { encoding: 'utf8', timeout: 180_000, shell: needsShell, windowsHide: true })
  const output = `${run.stdout}${run.stderr}`
  if (run.status !== 0) {
    console.error(`second-engine: engine exited with ${run.status ?? 'signal'}`)
    process.exit(1)
  }
  if (!output.includes(ACCEPTANCE_MARKER)) {
    console.error('second-engine: engine did not return the acceptance marker')
    process.exit(1)
  }
  console.log('second-engine: a real, authorized Agent engine completed the controlled task.')
}

main()
