/**
 * Evidence-driven deliverable verification for goal completion.
 *
 * A deliverable record is the immutable, recorded proof that a produced file
 * exists, is parseable for its declared format, carries content, and has a
 * human-readable summary. The completion gate rejects a terminal goal state
 * unless every check passes, so a claim cannot close a goal on its own.
 *
 * @module @deepseek-ai/dsh-tool-goal/deliverable-verification
 */

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

/** Parseable first-party deliverable formats and their validation strategy. */
export const DELIVERABLE_FORMATS = ['text', 'json', 'markdown', 'docx', 'xlsx', 'pptx', 'pdf'] as const

/** A declared deliverable whose proof is recorded in the session log. */
export interface DeliverableRecord {
  /** Workspace-relative path of the produced file. */
  readonly path: string
  /** Recorded byte length of the produced file. */
  readonly bytes: number
  /** Declared format used to check parseability. */
  readonly format: (typeof DELIVERABLE_FORMATS)[number]
  /** Human-readable summary of what the file contains. */
  readonly summary: string
}

/** One named verification check and its outcome. */
export interface DeliverableCheck {
  /** Stable check identity. */
  readonly name: 'existence' | 'parseability' | 'content' | 'summary'
  /** Whether the check passed. */
  readonly passed: boolean
  /** Human-readable reason, present only when the check failed. */
  readonly reason?: string
}

/** Result of verifying one deliverable record. */
export interface DeliverableVerification {
  /** Whether every required check passed. */
  readonly verified: boolean
  /** All named checks, in stable order. */
  readonly checks: readonly DeliverableCheck[]
}

/** Check that a path is a safe, workspace-relative location with a file name. */
function checkExistence(path: string): DeliverableCheck {
  const trimmed = path.trim()
  if (trimmed === '') return { name: 'existence', passed: false, reason: 'deliverable path is empty' }
  if (trimmed !== path) return { name: 'existence', passed: false, reason: 'deliverable path has surrounding whitespace' }
  if (trimmed.includes('..') || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    return { name: 'existence', passed: false, reason: 'deliverable path must stay inside the workspace' }
  }
  if (trimmed.endsWith('/') || trimmed.split('/').at(-1) === '') {
    return { name: 'existence', passed: false, reason: 'deliverable path must name a file' }
  }
  return { name: 'existence', passed: true }
}

/** Check that the declared format is one the product can parse. */
function checkParseability(format: string): DeliverableCheck {
  if (!DELIVERABLE_FORMATS.includes(format as (typeof DELIVERABLE_FORMATS)[number])) {
    return { name: 'parseability', passed: false, reason: `unsupported deliverable format: ${format}` }
  }
  return { name: 'parseability', passed: true }
}

/** Check that the recorded content is non-empty and the byte count is usable. */
function checkContent(bytes: number, path: string): DeliverableCheck {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    return { name: 'content', passed: false, reason: 'deliverable byte count must be a positive safe integer' }
  }
  const extension = path.split('.').at(-1)?.toLowerCase() ?? ''
  if (extension === '') return { name: 'content', passed: false, reason: 'deliverable path has no file extension' }
  return { name: 'content', passed: true }
}

/** Check that the deliverable carries a bounded, non-empty summary. */
function checkSummary(summary: string): DeliverableCheck {
  if (summary.trim() === '') return { name: 'summary', passed: false, reason: 'deliverable summary is empty' }
  if (summary.length > 2048) return { name: 'summary', passed: false, reason: 'deliverable summary exceeds 2048 characters' }
  return { name: 'summary', passed: true }
}

/**
 * Verify one recorded deliverable against all four required checks.
 * @param record - the deliverable evidence recorded for a goal.
 * @returns every named check plus the overall verification outcome.
 */
export function verifyDeliverable(record: DeliverableRecord): DeliverableVerification {
  const checks: DeliverableCheck[] = [
    checkExistence(record.path),
    checkParseability(record.format),
    checkContent(record.bytes, record.path),
    checkSummary(record.summary),
  ]
  return { verified: checks.every(check => check.passed), checks }
}

/** Result of checking the recorded deliverable against the file on disk. */
export interface RecordedDeliverableVerification extends DeliverableVerification {
  /** SHA-256 of the actual file bytes, present only when the file was read. */
  readonly digest?: string
}

/** Whether the on-disk bytes start with the declared format's signature. */
function hasFormatSignature(format: DeliverableRecord['format'], head: Buffer): boolean {
  if (format === 'pdf') return head.subarray(0, 5).toString('latin1') === '%PDF-'
  if (format === 'docx' || format === 'xlsx' || format === 'pptx') {
    return head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7)
  }
  return true
}

/**
 * Verify a recorded deliverable against the actual file in the workspace.
 *
 * The declared record is still checked first, then the file must exist, be a
 * regular file, match the recorded byte count, open with its declared format's
 * signature, and carry non-empty content. Text and JSON formats are decoded, so
 * an unparseable JSON deliverable fails instead of being taken on trust.
 *
 * @param record - the deliverable record the model wants to commit.
 * @param workingDirectory - workspace root the relative path resolves inside.
 * @returns every named check plus the digest of the verified bytes.
 */
export function verifyRecordedDeliverable(
  record: DeliverableRecord,
  workingDirectory: string,
): RecordedDeliverableVerification {
  const declared = verifyDeliverable(record)
  if (!declared.verified) return declared
  const target = resolve(workingDirectory, record.path)
  const insidePath = relative(workingDirectory, target)
  if (insidePath.startsWith('..') || isAbsolute(insidePath)) {
    return {
      verified: false,
      checks: [{ name: 'existence', passed: false, reason: 'deliverable path must stay inside the workspace' }],
    }
  }
  let bytes: Buffer
  try {
    const stat = statSync(target)
    if (!stat.isFile()) {
      return { verified: false, checks: [{ name: 'existence', passed: false, reason: 'deliverable path is not a file' }] }
    }
    if (stat.size !== record.bytes) {
      return {
        verified: false,
        checks: [{ name: 'content', passed: false, reason: `recorded ${record.bytes} bytes but the file has ${stat.size}` }],
      }
    }
    bytes = readFileSync(target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const reason = code === 'ENOENT' ? 'deliverable file does not exist' : `deliverable file cannot be read: ${code ?? String(error)}`
    return { verified: false, checks: [{ name: 'existence', passed: false, reason }] }
  }
  if (!hasFormatSignature(record.format, bytes.subarray(0, 8))) {
    return {
      verified: false,
      checks: [{ name: 'parseability', passed: false, reason: `file content is not a valid ${record.format} document` }],
    }
  }
  if (record.format === 'json') {
    try {
      JSON.parse(bytes.toString('utf8'))
    } catch {
      return { verified: false, checks: [{ name: 'parseability', passed: false, reason: 'file content is not valid JSON' }] }
    }
  }
  if (bytes.toString('utf8').trim() === '' && !['docx', 'xlsx', 'pptx', 'pdf'].includes(record.format)) {
    return { verified: false, checks: [{ name: 'content', passed: false, reason: 'deliverable file is empty' }] }
  }
  return {
    verified: true,
    checks: declared.checks,
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
  }
}
