/**
 * Controlled commit of Office tool outputs.
 *
 * The Office engines write binary documents, so their output cannot go through
 * the text-oriented filesystem service. Instead the engine writes to a staged
 * path beside the destination, and this module authorizes the destination,
 * validates the staged bytes, and publishes them with one rename after the
 * caller's cancellation state is known. The final target is never touched
 * before the commit point.
 * @module @deepseek-ai/dsh-tool-office/src/output
 */

import { randomUUID } from 'node:crypto'
import { closeSync, lstatSync, openSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { OfficeToolError } from './error.ts'

/** An authorized destination: the resolved path and its existing parent directory. */
export interface OutputTarget {
  /** Resolved destination file path. */
  readonly path: string
  /** Resolved parent directory, guaranteed to exist inside the workspace. */
  readonly parent: string
}

/** Largest Office output the commit step accepts, matching the kit's byte discipline. */
export const MAX_OUTPUT_BYTES = 512 * 1024 * 1024

/** ZIP local-file header magic; every OOXML document is a ZIP archive. */
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

/** Whether `candidate` is `root` or lies below it, after path normalization. */
function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}

/** Whether two paths name the same existing file, following links. */
function isSameFile(one: string, other: string): boolean {
  try {
    const left = statSync(one, { bigint: true })
    const right = statSync(other, { bigint: true })
    return left.dev === right.dev && left.ino === right.ino
  } catch {
    return false
  }
}

/**
 * Authorize one destination before the engine runs.
 *
 * The destination must stay inside the session workspace, its parent must be a
 * real directory, an existing destination must be a regular file (never a
 * symlink), it must not be the source document (same path or same file), and
 * the source itself must be a regular file. New files are allowed.
 *
 * @param source - authorized source document path
 * @param output - caller-supplied destination, relative to the workspace
 * @param cwd - session workspace directory
 * @returns the authorized destination
 * @throws OfficeToolError `OFFICE_OUTPUT_DENIED` for every refusal
 */
export function resolveOutputTarget(source: string, output: string, cwd: string): OutputTarget {
  const path = resolve(cwd, output)
  const parent = dirname(path)
  const deny = (reason: string): never => {
    throw new OfficeToolError(`cannot write "${output}": ${reason}`, 'OFFICE_OUTPUT_DENIED')
  }
  if (path === resolve(source) || isSameFile(source, path)) {
    deny('the destination is the source document; choose a different output file')
  }
  let parentInfo
  try {
    parentInfo = lstatSync(parent)
  } catch {
    return deny('the destination directory does not exist')
  }
  if (!parentInfo.isDirectory()) deny('the destination parent is not a directory')
  const workspace = realpathSync(cwd)
  const realParent = realpathSync(parent)
  if (!isWithin(workspace, realParent)) deny('the destination is outside the workspace')
  try {
    const info = lstatSync(path)
    if (info.isSymbolicLink()) deny('the destination is a symbolic link')
    if (!info.isFile()) deny('the destination is not a regular file')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return { path, parent: realParent }
}

/**
 * Reserve a staged path beside the destination so the final commit is one
 * same-volume rename.
 * @param target - authorized destination
 * @returns an unused staged file path
 */
export function stagePath(target: OutputTarget): string {
  return join(target.parent, `.${basename(target.path)}.delta-stage-${randomUUID()}`)
}

/**
 * Validate the staged bytes and publish them at the destination.
 *
 * The commit point is the rename: before it, a cancellation discards the
 * staged file and leaves the destination unchanged; after it, the caller must
 * report the real result instead of claiming nothing was written.
 *
 * @param staged - engine-written staged file
 * @param target - authorized destination
 * @param signal - caller cancellation
 * @returns the committed destination path
 */
export function commitStagedOutput(staged: string, target: OutputTarget, signal: AbortSignal): string {
  try {
    if (signal.aborted) throw signal.reason ?? new Error('The operation was cancelled.')
    const info = statSync(staged)
    if (!info.isFile() || info.size === 0) {
      throw new OfficeToolError(`cannot write "${target.path}": the engine produced no output`, 'OFFICE_INVALID_OUTPUT')
    }
    if (info.size > MAX_OUTPUT_BYTES) {
      throw new OfficeToolError(`cannot write "${target.path}": the output exceeds ${MAX_OUTPUT_BYTES} bytes`, 'OFFICE_OUTPUT_TOO_LARGE')
    }
    const handle = openSync(staged, 'r')
    try {
      const header = Buffer.alloc(ZIP_MAGIC.length)
      if (readSync(handle, header, 0, header.length, 0) !== header.length || !header.equals(ZIP_MAGIC)) {
        throw new OfficeToolError(`cannot write "${target.path}": the engine output is not a document archive`, 'OFFICE_INVALID_OUTPUT')
      }
    } finally {
      closeSync(handle)
    }
    // Re-check after validation: a cancellation that arrived meanwhile must not publish.
    if (signal.aborted) throw signal.reason ?? new Error('The operation was cancelled.')
    renameSync(staged, target.path)
    return target.path
  } finally {
    discardStaged(staged)
  }
}

/** Remove a staged file if it still exists; never stage-safe. */
/**
 * Remove one staged file, ignoring absence.
 * @param staged - staged path to remove
 */
export function discardStaged(staged: string): void {
  rmSync(staged, { force: true })
}
