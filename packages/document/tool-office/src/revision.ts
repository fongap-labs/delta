/** Packaged-Python bridge for tracked-change Word revisions. */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePrimaryRuntime, workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { OfficeToolError } from './error.ts'

const REVISION_TIMEOUT_MS = 120_000

/** Largest combined engine output kept in memory; beyond it the engine is stopped. */
const MAX_CAPTURE_BYTES = 1024 * 1024

/**
 * Prefer the unpacked sibling of a script shipped inside an Electron asar
 * archive: the packaged Python interpreter is an external process and cannot
 * read the archive's virtual paths.
 */
function shippedScript(file: string): string {
  const marker = `${sep}app.asar${sep}`
  if (!file.includes(marker)) return file
  const unpacked = file.replace(marker, `${sep}app.asar.unpacked${sep}`)
  return existsSync(unpacked) ? unpacked : file
}

/** Stop one engine process and its descendants. */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  } else {
    child.kill('SIGKILL')
  }
}

/** Run the interpreter with a JSON request on stdin and bounded output. */
function runPython(python: string, args: readonly string[], input: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('The operation was cancelled.'))
      return
    }
    const child = spawn(python, [...args], { windowsHide: true })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let captured = 0
    let settled = false
    const settle = (action: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      action()
    }
    const stop = (error: Error) => {
      killTree(child)
      settle(() => reject(error))
    }
    const timer = setTimeout(() => stop(new Error(`the engine timed out after ${REVISION_TIMEOUT_MS} ms`)), REVISION_TIMEOUT_MS)
    const onAbort = () => stop(signal?.reason instanceof Error ? signal.reason : new Error('The operation was cancelled.'))
    signal?.addEventListener('abort', onAbort, { once: true })
    const collect = (chunks: Buffer[], chunk: Buffer) => {
      captured += chunk.length
      if (captured > MAX_CAPTURE_BYTES) {
        stop(new Error(`the engine output exceeded ${MAX_CAPTURE_BYTES} bytes`))
        return
      }
      chunks.push(chunk)
    }
    child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk))
    child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk))
    child.on('error', error => settle(() => reject(error)))
    child.on('close', code => settle(() => {
      if (code === 0) resolveOutput(Buffer.concat(stdout).toString('utf8'))
      else reject(new Error(`exit ${String(code)}: ${Buffer.concat(stderr).toString('utf8').trim().slice(0, 2000)}`))
    }))
    child.stdin.end(input)
  })
}

/** The revision engine shipped beside the built package. */
export const REVISION_SCRIPT = shippedScript(fileURLToPath(new URL('../python/office_revision.py', import.meta.url)))

/** The workbook editor shipped beside the built package. */
export const WORKBOOK_SCRIPT = shippedScript(fileURLToPath(new URL('../python/office_workbook.py', import.meta.url)))

/** The presentation editor shipped beside the built package. */
export const PRESENTATION_SCRIPT = shippedScript(fileURLToPath(new URL('../python/office_presentation.py', import.meta.url)))

/** The PDF page and text engine shipped beside the built package. */
export const PDF_SCRIPT = shippedScript(fileURLToPath(new URL('../python/office_pdf.py', import.meta.url)))

/** The tabular analysis engine shipped beside the built package. */
export const DATA_SCRIPT = shippedScript(fileURLToPath(new URL('../python/office_data.py', import.meta.url)))

/** The cross-document fact checker shipped beside the built package. */
export const CROSS_CHECK_SCRIPT = shippedScript(fileURLToPath(new URL('../python/office_cross_check.py', import.meta.url)))

/** Per-file and per-term report of a cross-document check. */
export interface CrossCheckResult {
  readonly status: 'ok'
  readonly files: readonly { readonly path: string; readonly segments: number; readonly chars: number }[]
  readonly terms: readonly {
    readonly term: string
    readonly occurrences: readonly { readonly file: string; readonly count: number; readonly locations: readonly string[] }[]
    readonly missingIn: readonly string[]
  }[]
}

/** Deterministic analysis of one tabular source. */
export interface DataResult {
  readonly rows: number
  readonly columns: readonly string[]
  readonly missing: Readonly<Record<string, number>>
  readonly dtypes: Readonly<Record<string, string>>
  readonly numeric: Readonly<Record<string, Readonly<Record<string, number | null>>>>
  readonly grouped?: Readonly<Record<string, Readonly<Record<string, number | string | null>>>>
  readonly correlations?: Readonly<Record<string, Readonly<Record<string, number | null>>>>
  readonly regression?: {
    readonly x: string
    readonly y: string
    readonly rows: number
    readonly slope: number
    readonly intercept: number
    readonly r2: number
  }
}

/** Result of one PDF operation. */
export interface PdfResult {
  readonly status: 'ok'
  readonly mode: 'merge' | 'extract' | 'text' | 'rotate'
  readonly pages?: readonly number[] | null
  readonly pageCount?: number
  readonly text?: string
  readonly truncated?: boolean
  /** Pages whose text layer is empty; likely scanned images needing render + vision. */
  readonly emptyPages?: readonly number[]
}

/** One presentation edit requested from the editor. */
export interface PresentationOperation {
  readonly op: 'replace_text' | 'set_text' | 'list_shapes'
  readonly find?: string
  readonly replace?: string
  readonly slide?: number
  readonly shape?: number
  readonly text?: string
}

/** Per-shape change report returned by the presentation editor. */
export interface PresentationResult {
  readonly status: 'ok'
  readonly changes: readonly {
    readonly op: string
    readonly slide: number
    readonly shape: number
    readonly before: string
    readonly after: string
  }[]
  readonly shapes: readonly { readonly slide: number; readonly shape: number; readonly text: string }[]
}

/** One workbook edit requested from the editor. */
export interface WorkbookOperation {
  readonly op: 'set_cell' | 'rename_sheet' | 'list_sheets'
  readonly sheet?: string
  readonly cell?: string
  readonly value?: string | number
  readonly formula?: string
  readonly name?: string
}

/** Per-cell change report returned by the workbook editor. */
export interface WorkbookResult {
  readonly status: 'ok'
  readonly changes: readonly {
    readonly op: string
    readonly sheet?: string
    readonly cell?: string
    readonly before?: string | null
    readonly after?: string | null
    readonly name?: string
  }[]
  readonly sheets: readonly { readonly sheet: string; readonly rows: number; readonly columns: number; readonly usedRange: string }[]
}

/** One text edit or resolution requested from the revision engine. */
export interface RevisionOperation {
  readonly op: 'replace' | 'insert_after' | 'delete' | 'accept_all' | 'reject_all' | 'list_revisions' | 'accept_revision' | 'reject_revision' | 'list_paragraphs' | 'set_paragraph' | 'list_tables' | 'set_table_cell' | 'list_comments' | 'add_comment'
  readonly id?: number
  readonly find?: string
  readonly replace?: string
  readonly text?: string
  readonly index?: number
  readonly table?: number
  readonly row?: number
  readonly column?: number
}

/** Result reported by the revision engine for one request. */
export interface RevisionResult {
  readonly status: 'ok'
  readonly author: string
  readonly applied: readonly {
    readonly op: string
    readonly find?: string
    readonly id?: number
    readonly index?: number
    readonly table?: number
    readonly row?: number
    readonly column?: number
    readonly matched?: boolean
  }[]
  readonly revisions: readonly { readonly id: number; readonly kind: 'insertion' | 'deletion'; readonly author: string; readonly date: string; readonly text: string }[]
  readonly diff: readonly string[]
  readonly paragraphs: readonly { readonly index: number; readonly style: string; readonly text: string }[]
  readonly tables: readonly {
    readonly table: number
    readonly rows: number
    readonly columns: number
    readonly firstRow: readonly string[]
  }[]
  readonly comments: readonly { readonly id: number; readonly author: string; readonly date: string; readonly text: string }[]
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
 * @param signal - caller cancellation; an aborted call rejects with its reason.
 * @returns the engine's per-operation report.
 * @throws OfficeToolError when the engine rejects the request or fails.
 */
export async function runOfficeRevision(
  python: string,
  request: { readonly input: string; readonly output: string; readonly author: string; readonly operations: readonly RevisionOperation[] },
  signal?: AbortSignal,
): Promise<RevisionResult> {
  try {
    const stdout = await runPython(python, [REVISION_SCRIPT], JSON.stringify(request), signal)
    return JSON.parse(stdout.trim()) as RevisionResult
  } catch (error) {
    // Cancellation is the caller's own state, not an engine failure.
    if (signal?.aborted) throw signal.reason ?? error
    const detail = error instanceof Error ? error.message : String(error)
    throw new OfficeToolError(`Word revision failed: ${detail}`, 'OFFICE_CONVERSION_FAILED', { cause: error })
  }
}

/**
 * Edit one workbook through the packaged Python and report every changed cell.
 * @param python - bundled interpreter path.
 * @param request - input, output, and the edits to apply.
 * @returns the per-cell change report.
 * @throws OfficeToolError when the editor rejects the request or fails.
 */
export async function runOfficeWorkbook(
  python: string,
  request: { readonly input: string; readonly output: string; readonly operations: readonly WorkbookOperation[] },
): Promise<WorkbookResult> {
  try {
    const stdout = await runPython(python, [WORKBOOK_SCRIPT], JSON.stringify(request))
    return JSON.parse(stdout.trim()) as WorkbookResult
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OfficeToolError(`Workbook edit failed: ${detail}`, 'OFFICE_CONVERSION_FAILED', { cause: error })
  }
}

/**
 * Edit one presentation through the packaged Python and report every changed shape.
 * @param python - bundled interpreter path.
 * @param request - input, output, and the edits to apply.
 * @returns the per-shape change report.
 * @throws OfficeToolError when the editor rejects the request or fails.
 */
export async function runOfficePresentation(
  python: string,
  request: { readonly input: string; readonly output: string; readonly operations: readonly PresentationOperation[] },
): Promise<PresentationResult> {
  try {
    const stdout = await runPython(python, [PRESENTATION_SCRIPT], JSON.stringify(request))
    return JSON.parse(stdout.trim()) as PresentationResult
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OfficeToolError(`Presentation edit failed: ${detail}`, 'OFFICE_CONVERSION_FAILED', { cause: error })
  }
}

/**
 * Run one PDF page or text operation through the packaged Python.
 * @param python - bundled interpreter path.
 * @param request - mode, input, optional pages, extra merge sources, and output.
 * @returns the operation report, including extracted text in text mode.
 * @throws OfficeToolError when the engine rejects the request or fails.
 */
export async function runOfficePdf(
  python: string,
  request: {
    readonly mode: 'merge' | 'extract' | 'text' | 'rotate'
    readonly input: string
    readonly output?: string
    readonly pages?: string
    readonly extra?: readonly string[]
    readonly angle?: number
  },
): Promise<PdfResult> {
  try {
    const stdout = await runPython(python, [PDF_SCRIPT], JSON.stringify(request))
    return JSON.parse(stdout.trim()) as PdfResult
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OfficeToolError(`PDF operation failed: ${detail}`, 'OFFICE_CONVERSION_FAILED', { cause: error })
  }
}

/**
 * Analyze one CSV or Excel source through the packaged Python.
 * @param python - bundled interpreter path.
 * @param request - input, optional sheet, grouping column, metric, and row limit.
 * @returns shape, missing counts, dtypes, numeric summary, and optional grouping.
 * @throws OfficeToolError when the engine rejects the request or fails.
 */
export async function runOfficeData(
  python: string,
  request: {
    readonly input: string
    readonly sheet?: string
    readonly groupBy?: string
    readonly metric?: string
    readonly top?: number
    readonly x?: string
    readonly y?: string
  },
): Promise<DataResult> {
  try {
    const stdout = await runPython(python, [DATA_SCRIPT], JSON.stringify(request))
    return JSON.parse(stdout.trim()) as DataResult
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OfficeToolError(`Data analysis failed: ${detail}`, 'OFFICE_CONVERSION_FAILED', { cause: error })
  }
}

/**
 * Cross-check shared terms across several documents through the packaged Python.
 * @param python - bundled interpreter path.
 * @param request - absolute input paths and the terms to locate.
 * @returns per-file sizes and per-term occurrences, locations, and missing files.
 * @throws OfficeToolError when the engine rejects the request or fails.
 */
export async function runOfficeCrossCheck(
  python: string,
  request: { readonly inputs: readonly string[]; readonly terms: readonly string[] },
): Promise<CrossCheckResult> {
  try {
    const stdout = await runPython(python, [CROSS_CHECK_SCRIPT], JSON.stringify(request))
    return JSON.parse(stdout.trim()) as CrossCheckResult
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OfficeToolError(`Cross-document check failed: ${detail}`, 'OFFICE_CONVERSION_FAILED', { cause: error })
  }
}
