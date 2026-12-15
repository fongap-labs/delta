/** Packaged-Python bridge for tracked-change Word revisions. */

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePrimaryRuntime, workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { OfficeToolError } from './error.ts'

const REVISION_TIMEOUT_MS = 120_000

/** Run the interpreter with a JSON request on stdin and bounded output. */
function runPython(python: string, args: readonly string[], input: string): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    const child = spawn(python, [...args], { windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), REVISION_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolveOutput(stdout)
      else reject(new Error(`exit ${String(code)}: ${stderr.trim().slice(0, 2000)}`))
    })
    child.stdin.end(input)
  })
}

/** The revision engine shipped beside the built package. */
export const REVISION_SCRIPT = fileURLToPath(new URL('../python/office_revision.py', import.meta.url))

/** One text edit or resolution requested from the revision engine. */
export interface RevisionOperation {
  readonly op: 'replace' | 'insert_after' | 'delete' | 'accept_all' | 'reject_all'
  readonly find?: string
  readonly replace?: string
  readonly text?: string
}

/** Result reported by the revision engine for one request. */
export interface RevisionResult {
  readonly status: 'ok'
  readonly author: string
  readonly applied: readonly { readonly op: string; readonly find?: string; readonly matched?: boolean }[]
}

/**
 * Resolve the packaged Python interpreter from the primary runtime contract.
 * @param primaryRuntime - runtime payload root, by default `DSH_PRIMARY_RUNTIME`.
 * @returns absolute path of the bundled interpreter.
 * @throws OfficeToolError when the runtime is absent or its metadata is invalid.
 */
export function resolveOfficePython(primaryRuntime = process.env.DSH_PRIMARY_RUNTIME): string {
  if (primaryRuntime === undefined || primaryRuntime.trim() === '') {
    throw new OfficeToolError(
      'Word revision needs the bundled Python runtime; start Delta from its packaged installation.',
      'OFFICE_UNAVAILABLE',
    )
  }
  try {
    const manifest = parsePrimaryRuntime(JSON.parse(readFileSync(join(primaryRuntime, 'runtime.json'), 'utf8')))
    if (manifest.platform !== process.platform || manifest.arch !== process.arch) {
      throw new Error(`runtime targets ${manifest.platform}-${manifest.arch}`)
    }
    return workspaceDependencyPaths(primaryRuntime, manifest).python
  } catch (error) {
    throw new OfficeToolError(
      `Word revision cannot use the bundled Python runtime: ${error instanceof Error ? error.message : String(error)}`,
      'OFFICE_UNAVAILABLE',
      { cause: error },
    )
  }
}

/**
 * Apply tracked-change operations to one Word document through the packaged Python.
 * @param python - bundled interpreter path.
 * @param request - input, output, author, and operations.
 * @returns the engine's per-operation report.
 * @throws OfficeToolError when the engine rejects the request or fails.
 */
export async function runOfficeRevision(
  python: string,
  request: { readonly input: string; readonly output: string; readonly author: string; readonly operations: readonly RevisionOperation[] },
): Promise<RevisionResult> {
  try {
    const stdout = await runPython(python, [REVISION_SCRIPT], JSON.stringify(request))
    return JSON.parse(stdout.trim()) as RevisionResult
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OfficeToolError(`Word revision failed: ${detail}`, 'OFFICE_CONVERSION_FAILED', { cause: error })
  }
}
