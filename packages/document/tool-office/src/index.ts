/**
 * Model-facing Office tools render document pages, convert documents, and recalculate workbooks through the shared
 * `officeKit` service. Tools are admitted after an Office skill loads; a missing service makes admitted calls fail
 * as `unavailable`. Reads use the filesystem backend's read authority; each call reads
 * one source byte before the service runs, so a cached result never answers a call that cannot read the source.
 * Converted files stay in the Office kit's private output store; the model copies them into the workspace with the
 * shell, so these tools write no workspace file.
 * @module @deepseek-ai/dsh-tool-office
 */

import { basename, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AttachmentError, type ImageAttachmentRef, type ImageMediaType } from '@deepseek-ai/dsh-attachment'
import { FsError, type FsInfo, type FsTarget } from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-llm'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-skill'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { OfficeSourceKey } from '@deepseek-ai/dsh-office-kit/types'
import { OfficeKitError, type OfficeDocumentExtension, type OfficeImageInputExtension, type OfficeKit,
  type OfficeKitSource, type OfficeWorkbookExtension } from '@deepseek-ai/dsh-office-kit'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolActivationContext, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { checkParameterNames, checkRenderArguments, checkConversionArguments, extensionOf, inputFamily, OUTPUT_FORMATS,
  RECALCULATION_FORMATS,
  type OfficeRenderArgs, type OfficeConvertArgs, type OfficeRecalculateArgs, type OfficeFamily, type OfficeOperationName,
  type OfficeToolName } from './formats.ts'
import { renderFileContent, renderImagesContent, type OfficeFileFormats, type OfficeFileValue,
  type OfficeRenderValue } from './content.ts'
import { OFFICE_KIT_FAILURE_CODES, OfficeToolError } from './error.ts'
import { resolveOfficePython, runOfficeCrossCheck, runOfficeData, runOfficePdf, runOfficePresentation, runOfficeRevision, runOfficeWorkbook, type RevisionOperation } from './revision.ts'

export type { OfficeToolErrorCode } from './error.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-office'

/** Required services; `officeKit` is read at each call, and `attachments` and `llm` are checked when rendering. */
export const inject = ['tools', 'fs', 'workingDirectory', 'agents']

/** Activation skills and render bounds; lower deployment attachment limits take precedence. */
export interface Config {
  /** Skill names whose successful loading admits all three tools from the following step. */
  activationSkills: string[]
  /** Maximum images one render returns, including worksheet fragments. */
  maxImages: number
  /** Maximum pixels of each image. */
  maxImagePixels: number
  /** Maximum width and height of each image in pixels. */
  maxImageDimension: number
  /** Maximum PNG bytes across all images of one render. */
  maxImageBytes: number
}

/** Validated activation skills and render bounds. */
export const Config: z<Partial<Config>, Config> = z.object({
  activationSkills: z.array(z.string().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).min(1)
    .default(['office']),
  maxImages: z.natural().min(1).max(10_000).default(20),
  maxImagePixels: z.natural().min(1).max(16_777_216).default(8_388_608),
  maxImageDimension: z.natural().min(1).max(16_777_216).default(8192),
  maxImageBytes: z.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(32 * 1024 * 1024),
})

/** Stored encodings of a rendered PNG: attachment normalization keeps it or re-encodes it as JPEG or WebP. */
const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const satisfies readonly ImageMediaType[]

const IMAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer' },
    sheet: { type: 'string' },
    range: { type: 'string' },
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', enum: IMAGE_MEDIA_TYPES, required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    originalDimensions: {
      type: 'object', additionalProperties: false,
      properties: { width: { type: 'integer', required: true }, height: { type: 'integer', required: true } },
    },
  },
} as const

const MISSING_FONTS_SCHEMA = { type: 'array', required: true, items: { type: 'string' } } as const
const OFFICE_TOOL_NAMES: readonly string[] = ['office_render', 'office_convert', 'office_recalculate', 'office_revise', 'office_edit_workbook', 'office_edit_presentation', 'office_pdf', 'office_analyze_data', 'office_cross_check']

/** Parameters of the cross-document fact checker. */
const CROSS_CHECK_PARAMETERS = {
  inputs: { type: 'array', items: { type: 'string' }, required: true, description: 'Workspace files (docx, xlsx, pptx, pdf, csv, md, txt) to read; never modified.' },
  terms: { type: 'array', items: { type: 'string' }, required: true, description: 'Exact facts or phrases to locate in every file.' },
} as const

/** Accepted parameter names of the cross-check tool. */
const CROSS_CHECK_PARAMETER_NAMES: readonly string[] = Object.keys(CROSS_CHECK_PARAMETERS)

/** Parameters of the tabular analysis tool. */
const DATA_PARAMETERS = {
  input: { type: 'string', required: true, description: 'CSV or Excel file to analyze; never modified.' },
  sheet: { type: 'string', description: 'Worksheet name for Excel input; defaults to the first sheet.' },
  groupBy: { type: 'string', description: 'Column whose distinct values group the summary.' },
  metric: { type: 'string', description: 'Numeric column aggregated per group; omit to count rows.' },
  top: { type: 'integer', description: 'Maximum grouped rows returned, in source order.' },
  x: { type: 'string', description: 'Independent numeric column for a linear regression.' },
  y: { type: 'string', description: 'Dependent numeric column for a linear regression.' },
} as const

/** Accepted parameter names of the analysis tool. */
const DATA_PARAMETER_NAMES: readonly string[] = Object.keys(DATA_PARAMETERS)

/** Parameters of the PDF page and text tool. */
const PDF_PARAMETERS = {
  input: { type: 'string', required: true, description: 'PDF to read; never modified.' },
  output: { type: 'string', description: 'Destination .pdf for merge or page extraction.' },
  pages: { type: 'string', description: 'Page selection such as 1-3,5 for extraction or text.' },
  extra: { type: 'array', items: { type: 'string' }, description: 'Additional PDFs appended by a merge, in order.' },
  text: { type: 'boolean', description: 'Extract text instead of writing a PDF.' },
  angle: { type: 'integer', description: 'Rotate the selected pages by this multiple of 90 degrees.' },
} as const

/** Accepted parameter names of the PDF tool. */
const PDF_PARAMETER_NAMES: readonly string[] = Object.keys(PDF_PARAMETERS)

/** Parameters of the presentation editing tool. */
const PRESENTATION_PARAMETERS = {
  input: { type: 'string', required: true, description: 'Presentation (.pptx) to edit; never modified.' },
  output: { type: 'string', required: true, description: 'Destination .pptx for the edited copy.' },
  find: { type: 'string', description: 'Exact text replaced across every slide when provided.' },
  replace: { type: 'string', description: 'Replacement text for find; defaults to removing it.' },
  slide: { type: 'integer', description: 'One-based slide number for a targeted text replacement.' },
  shape: { type: 'integer', description: 'One-based shape number on that slide.' },
  text: { type: 'string', description: 'Complete replacement text for the targeted shape.' },
  list_shapes: { type: 'boolean', description: 'List every text shape with its slide and shape number instead of editing.' },
} as const

/** Accepted parameter names of the presentation tool. */
const PRESENTATION_PARAMETER_NAMES: readonly string[] = Object.keys(PRESENTATION_PARAMETERS)

/** Parameters of the workbook editing tool. */
const WORKBOOK_PARAMETERS = {
  input: { type: 'string', required: true, description: 'Workbook (.xlsx) to edit; never modified.' },
  output: { type: 'string', required: true, description: 'Destination .xlsx for the edited copy.' },
  sheet: { type: 'string', description: 'Worksheet name; defaults to the first sheet.' },
  cell: { type: 'string', description: 'Cell address such as B2, for a value or formula edit.' },
  value: { type: 'string', description: 'Text written to cell.' },
  number: { type: 'number', description: 'Numeric value written to cell.' },
  formula: { type: 'string', description: 'Formula written to cell, for example =SUM(A1:A3).' },
  name: { type: 'string', description: 'New worksheet name; renames sheet instead of editing a cell.' },
  list_sheets: { type: 'boolean', description: 'List worksheets with their dimensions and used range.' },
} as const

/** Accepted parameter names of the workbook tool. */
const WORKBOOK_PARAMETER_NAMES: readonly string[] = Object.keys(WORKBOOK_PARAMETERS)

/** Parameters of the tracked-change Word revision tool. */
const REVISE_PARAMETERS = {
  input: { type: 'string', required: true, description: 'Word document (.docx) to revise; never modified.' },
  output: { type: 'string', required: true, description: 'Destination .docx for the revised copy.' },
  find: { type: 'string', description: 'Exact text to match. Required unless resolve is accept or reject.' },
  replace: { type: 'string', description: 'Replacement text, or text inserted after find with mode insert_after.' },
  mode: { type: 'string', enum: ['replace', 'insert_after', 'delete'], description: 'Edit kind; defaults to replace.' },
  resolve: { type: 'string', enum: ['none', 'accept', 'reject'], description: 'Accept or reject every revision instead of editing; defaults to none.' },
  author: { type: 'string', description: 'Revision author recorded in the document; defaults to Delta.' },
  revision_id: { type: 'integer', description: 'Revision id from a previous call, for revision_action.' },
  revision_action: { type: 'string', enum: ['accept', 'reject'], description: 'Accept or reject that one revision.' },
  list_revisions: { type: 'boolean', description: 'List the stored revisions instead of editing.' },
  list_paragraphs: { type: 'boolean', description: 'List body paragraphs with their index, style, and text.' },
  paragraph: { type: 'integer', description: 'One-based paragraph index to replace as a tracked change.' },
  paragraph_text: { type: 'string', description: 'New text for that paragraph.' },
  list_tables: { type: 'boolean', description: 'List tables with their dimensions and header row.' },
  table: { type: 'integer', description: 'One-based table index.' },
  row: { type: 'integer', description: 'One-based row index in that table.' },
  column: { type: 'integer', description: 'One-based cell index in that row.' },
  cell_text: { type: 'string', description: 'New text for that cell, recorded as a tracked change.' },
  list_comments: { type: 'boolean', description: 'List stored Word comments instead of editing.' },
  comment_text: { type: 'string', description: 'Comment anchored at the first occurrence of find.' },
} as const

/** Accepted parameter names of the revision tool. */
const REVISE_PARAMETER_NAMES: readonly string[] = Object.keys(REVISE_PARAMETERS)

const RENDER_PARAMETERS = {
  input: { type: 'string', required: true, description: 'Path to doc, docx, odt, xls, xlsx, ods, ppt, pptx, odp, or pdf; not modified.' },
  pages: {
    type: 'array', items: { type: 'integer' },
    description: 'Distinct one-based pages or slides; omit for all. Spreadsheets use sheet and range instead.',
  },
  sheet: {
    type: 'string',
    description: 'Exact worksheet name; omit to render every visible sheet.',
  },
  range: { type: 'string', description: 'A1 range, such as A1:H40; requires sheet. Omit for the used area.' },
  dpi: { type: 'integer', description: 'Resolution from 24 to 600; default 144.' },
} as const

const CONVERT_PARAMETERS = {
  input: { type: 'string', required: true, description: 'Path to doc, docx, odt, xls, xlsx, ods, ppt, pptx, or odp; not modified.' },
  format: {
    type: 'string', required: true, enum: OUTPUT_FORMATS,
    description: 'Word: pdf, docx, odt, txt. Excel: pdf, xlsx, ods, csv. PowerPoint: pdf, pptx, odp.',
  },
  sheet: { type: 'string', description: 'Exact worksheet name for CSV only; required when the workbook has several sheets.' },
} as const

const RECALCULATE_PARAMETERS = {
  input: { type: 'string', required: true, description: 'Path to an xls, xlsx, or ods workbook; not modified.' },
  format: { type: 'string', required: true, enum: RECALCULATION_FORMATS, description: 'Output workbook format.' },
} as const

const PARAMETER_NAMES: Readonly<Record<OfficeToolName, readonly string[]>> = {
  office_render: Object.keys(RENDER_PARAMETERS),
  office_convert: Object.keys(CONVERT_PARAMETERS),
  office_recalculate: Object.keys(RECALCULATE_PARAMETERS),
  office_revise: REVISE_PARAMETER_NAMES,
  office_edit_workbook: WORKBOOK_PARAMETER_NAMES,
  office_edit_presentation: PRESENTATION_PARAMETER_NAMES,
  office_pdf: PDF_PARAMETER_NAMES,
  office_analyze_data: DATA_PARAMETER_NAMES,
  office_cross_check: CROSS_CHECK_PARAMETER_NAMES,
}

/** Output definition of a file-producing `operation` whose `format` is one of `formats`. */
function fileOutput<const Operation extends 'convert' | 'recalculate', const Formats extends readonly string[]>(operation: Operation, formats: Formats) {
  return {
    schema: { type: 'object', additionalProperties: false, properties: {
      operation: { type: 'string', const: operation, required: true },
      path: { type: 'string', required: true, description: 'Canonical absolute input path.' },
      file: { type: 'string', required: true, description: 'Absolute path of the temporary output file.' },
      format: { type: 'string', required: true, enum: formats },
      bytes: { type: 'integer', required: true },
      pageCount: { type: 'integer', description: 'Page count the converter reports for the output.' },
      missingFonts: MISSING_FONTS_SCHEMA,
    } },
    render: (_args: unknown, value: OfficeFileValue<Operation>) => renderFileContent(value),
    presentationMeta: (_args: unknown, value: OfficeFileValue<Operation>) => ({ path: value.path, file: value.file }),
  } as const
}

/**
 * Register Office tools admitted after a successful skill load or an earlier Office declaration.
 * @param ctx - registration scope; disposing it removes the tools.
 * @param config - validated activation skills and render bounds.
 */
export function apply(ctx: Context, config: Config): void {
  const skills = new Set(config.activationSkills)
  const marked = new WeakSet<Agent>()
  ctx.on('tools/result', (exec, result) => {
    if (exec.agent === undefined || exec.name !== 'skill' || result.isError) return
    const args = exec.arguments
    if (typeof args === 'object' && args !== null && 'name' in args && typeof args.name === 'string' && skills.has(args.name)) {
      marked.add(exec.agent)
    }
  })
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'skill-invocation' || !skills.has(event.data.source.name)) return
    const agent = ctx.agents.get(session.id)
    if (agent?.session === session) marked.add(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => { marked.delete(agent) })
  // Native request headers retain these declarations across resume and fork. PTC headers contain only run_code;
  // after losing the in-memory mark, a PTC agent must load an Office skill again.
  const when = ({ agent }: ToolActivationContext): boolean => marked.has(agent)
    || agent.session.requestHeader()?.tools?.some(tool => OFFICE_TOOL_NAMES.includes(tool.name)) === true
  ctx.tools.register(defineTool({
    name: 'office_render',
    description: 'Render document pages, slides, or worksheet areas as images you can view.',
    parameters: RENDER_PARAMETERS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          operation: { type: 'string', const: 'render', required: true },
          path: { type: 'string', required: true, description: 'Canonical absolute input path.' },
          pageCount: { type: 'integer', required: true, description: 'Pages or slides of a document, or visible worksheets.' },
          dpi: { type: 'integer', required: true },
          images: { type: 'array', required: true, items: IMAGE_SCHEMA },
          missingFonts: MISSING_FONTS_SCHEMA,
        },
      },
      render: (_args, value) => renderImagesContent(value),
      presentationMeta: (_args, value) => ({ path: value.path }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec): Promise<OfficeRenderValue> {
      checkParameterNames('office_render', args, PARAMETER_NAMES)
      checkRenderArguments(args, inputFamily('render', args.input))
      const { agent, kit, target, source } = await prepareInput(ctx, exec, 'render', args.input)
      return render(ctx, kit, config, agent, exec.signal, args, target, source)
    },
    presentCall: args => ({ card: 'generic', title: `Render ${args.input}`, kind: 'read', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_convert',
    description: 'Convert a document to another format. Return a temporary file to copy to its destination with the shell.',
    parameters: CONVERT_PARAMETERS,
    output: fileOutput('convert', OUTPUT_FORMATS),
    isConcurrencySafe: () => false,
    async execute(args, exec): Promise<OfficeFileValue<'convert'>> {
      checkParameterNames('office_convert', args, PARAMETER_NAMES)
      // `inputFamily` rejects PDF for convert and recalculate.
      checkConversionArguments(args, inputFamily('convert', args.input) as Exclude<OfficeFamily, 'pdf'>)
      const { agent, kit, target, source } = await prepareInput(ctx, exec, 'convert', args.input)
      return convertFile(ctx, kit, agent, exec.signal, 'convert', args, target, source)
    },
    presentCall: args => ({ card: 'generic', title: `Convert ${args.input} to ${args.format}`, kind: 'other', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_recalculate',
    description: 'Recalculate spreadsheet formulas. Return a temporary workbook to copy to its destination with the shell.',
    parameters: RECALCULATE_PARAMETERS,
    output: fileOutput('recalculate', RECALCULATION_FORMATS),
    isConcurrencySafe: () => false,
    async execute(args, exec): Promise<OfficeFileValue<'recalculate'>> {
      checkParameterNames('office_recalculate', args, PARAMETER_NAMES)
      inputFamily('recalculate', args.input)
      const { agent, kit, target, source } = await prepareInput(ctx, exec, 'recalculate', args.input)
      return convertFile(ctx, kit, agent, exec.signal, 'recalculate', args, target, source)
    },
    presentCall: args => ({ card: 'generic', title: `Recalculate ${args.input}`, kind: 'other', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_revise',
    description: 'Edit a Word document with tracked changes, or accept/reject every revision. Writes a new .docx copy; the input stays unchanged.',
    parameters: REVISE_PARAMETERS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          operation: { type: 'string', const: 'revise', required: true },
          input: { type: 'string', required: true },
          output: { type: 'string', required: true },
          author: { type: 'string', required: true },
          comments: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                id: { type: 'integer', required: true },
                author: { type: 'string', required: true },
                date: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
          applied: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                op: { type: 'string', required: true },
                find: { type: 'string' },
                id: { type: 'integer' },
                index: { type: 'integer' },
                table: { type: 'integer' },
                row: { type: 'integer' },
                column: { type: 'integer' },
                matched: { type: 'boolean' },
              },
            },
          },
          revisions: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                id: { type: 'integer', required: true },
                kind: { type: 'string', required: true },
                author: { type: 'string', required: true },
                date: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
          paragraphs: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                index: { type: 'integer', required: true },
                style: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
          diff: { type: 'array', items: { type: 'string' }, required: true },
          tables: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                table: { type: 'integer', required: true },
                rows: { type: 'integer', required: true },
                columns: { type: 'integer', required: true },
                firstRow: { type: 'array', items: { type: 'string' }, required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      checkParameterNames('office_revise', args, PARAMETER_NAMES)
      const mode = args.mode ?? 'replace'
      const resolution = args.resolve ?? 'none'
      if (mode !== 'replace' && mode !== 'insert_after' && mode !== 'delete') {
        throw new ToolArgsError(['invalid arguments: mode must be replace, insert_after, or delete'])
      }
      if (resolution !== 'none' && resolution !== 'accept' && resolution !== 'reject') {
        throw new ToolArgsError(['invalid arguments: resolve must be none, accept, or reject'])
      }
      if (!args.input.endsWith('.docx') || !args.output.endsWith('.docx')) {
        throw new ToolArgsError(['invalid arguments: input and output must be .docx files'])
      }
      const isList = args.list_revisions === true
      const hasRevision = args.revision_id !== undefined || args.revision_action !== undefined
      if (hasRevision && (args.revision_id === undefined || args.revision_action === undefined)) {
        throw new ToolArgsError(['invalid arguments: revision_action requires revision_id'])
      }
      if ([isList, hasRevision].filter(Boolean).length > 1) {
        throw new ToolArgsError(['invalid arguments: use one of list_revisions, revision_action, or a text edit'])
      }
      if (!isList && !hasRevision && resolution === 'none' && (args.find === undefined || args.find === '')) {
        throw new ToolArgsError(['invalid arguments: find is required unless resolve accepts or rejects revisions'])
      }
      if (!isList && !hasRevision && resolution === 'none' && mode !== 'delete' && args.replace === undefined) {
        throw new ToolArgsError(['invalid arguments: replace is required for replace and insert_after modes'])
      }
      const isParagraphList = args.list_paragraphs === true
      const hasParagraphEdit = args.paragraph !== undefined || args.paragraph_text !== undefined
      if (hasParagraphEdit && (args.paragraph === undefined || args.paragraph_text === undefined)) {
        throw new ToolArgsError(['invalid arguments: paragraph and paragraph_text go together'])
      }
      if (isParagraphList && hasParagraphEdit) {
        throw new ToolArgsError(['invalid arguments: use list_paragraphs or a paragraph edit, not both'])
      }
      if (!isParagraphList && !hasParagraphEdit && resolution === 'none' && (args.find === undefined || args.find === '')) {
        throw new ToolArgsError(['invalid arguments: find is required unless resolve accepts or rejects revisions'])
      }
      if (!isParagraphList && !hasParagraphEdit && resolution === 'none' && mode !== 'delete' && args.replace === undefined) {
        throw new ToolArgsError(['invalid arguments: replace is required for replace and insert_after modes'])
      }
      const isTableList = args.list_tables === true
      const hasTableEdit = args.table !== undefined || args.row !== undefined || args.column !== undefined || args.cell_text !== undefined
      const isCompleteTableEdit = args.table !== undefined && args.row !== undefined
        && args.column !== undefined && args.cell_text !== undefined
      if (hasTableEdit && !isCompleteTableEdit) {
        throw new ToolArgsError(['invalid arguments: table, row, column and cell_text go together'])
      }
      if (!isTableList && !hasTableEdit && resolution === 'none' && (args.find === undefined || args.find === '')) {
        throw new ToolArgsError(['invalid arguments: find is required unless resolve accepts or rejects revisions'])
      }
      if (!isTableList && !hasTableEdit && resolution === 'none' && mode !== 'delete' && args.replace === undefined) {
      const isCommentList = args.list_comments === true
      const isCommentAdd = args.comment_text !== undefined
      if (isCommentList && isCommentAdd) {
        throw new ToolArgsError(['invalid arguments: use list_comments or comment_text, not both'])
      }
      if (isCommentAdd && (args.find === undefined || args.find === '')) {
        throw new ToolArgsError(['invalid arguments: a comment needs find to anchor it'])
      }
      if (!isCommentList && !isCommentAdd && resolution === 'none' && (args.find === undefined || args.find === '')) {
        throw new ToolArgsError(['invalid arguments: find is required unless resolve accepts or rejects revisions'])
      }
      if (!isCommentList && !isCommentAdd && resolution === 'none' && mode !== 'delete' && args.replace === undefined) {
        throw new ToolArgsError(['invalid arguments: replace is required for replace and insert_after modes'])
      }
      if (exec.agent === undefined) {
        throw new ToolContextUnavailableError('cannot revise a document: Office tools run only in an Agent step')
      }
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const { target, info } = await readableInput(ctx, args.input, { cwd, signal: exec.signal })
      await authorizeContent(ctx, target, info, exec.signal)
      const operations: RevisionOperation[] = isList
        ? [{ op: 'list_revisions' }]
        : isParagraphList
          ? [{ op: 'list_paragraphs' }]
          : isTableList
            ? [{ op: 'list_tables' }]
            : hasRevision
              ? [{ op: args.revision_action === 'accept' ? 'accept_revision' : 'reject_revision', id: args.revision_id as number }]
              : hasParagraphEdit
                ? [{ op: 'set_paragraph', index: args.paragraph as number, text: args.paragraph_text as string }]
                : hasTableEdit
                  ? [{ op: 'set_table_cell', table: args.table as number, row: args.row as number, column: args.column as number, text: args.cell_text as string }]
                  : resolution === 'none'
                    ? [mode === 'insert_after'
                      ? { op: 'insert_after', find: args.find as string, text: args.replace as string }
                      : { op: mode, find: args.find as string, ...args.replace === undefined ? {} : { replace: args.replace } }]
                    : [{ op: resolution === 'accept' ? 'accept_all' : 'reject_all' }]
      const operations: RevisionOperation[] = isCommentList
        ? [{ op: 'list_comments' }]
        : isCommentAdd
          ? [{ op: 'add_comment', find: args.find as string, text: args.comment_text as string }]
          : resolution === 'none'
            ? [mode === 'insert_after'
              ? { op: 'insert_after', find: args.find as string, text: args.replace as string }
              : { op: mode, find: args.find as string, ...args.replace === undefined ? {} : { replace: args.replace } }]
            : [{ op: resolution === 'accept' ? 'accept_all' : 'reject_all' }]
      const result = await runOfficeRevision(resolveOfficePython(), {
        input: resolve(cwd, args.input),
        output: resolve(cwd, args.output),
        author: args.author ?? 'Delta',
        operations,
      })
      return {
        operation: 'revise' as const,
        input: args.input,
        output: args.output,
        author: result.author,
        applied: result.applied.map(entry => ({
          op: entry.op,
          ...entry.find === undefined ? {} : { find: entry.find },
          ...entry.id === undefined ? {} : { id: entry.id },
          ...entry.table === undefined ? {} : { table: entry.table },
          ...entry.row === undefined ? {} : { row: entry.row },
          ...entry.column === undefined ? {} : { column: entry.column },
          ...entry.matched === undefined ? {} : { matched: entry.matched },
          ...entry.index === undefined ? {} : { index: entry.index },
        })),
        revisions: result.revisions.map(revision => ({ ...revision })),
        diff: [...result.diff],
        paragraphs: result.paragraphs.map(paragraph => ({ index: paragraph.index, style: paragraph.style, text: paragraph.text })),
        tables: result.tables.map(table => ({
          table: table.table, rows: table.rows, columns: table.columns, firstRow: [...table.firstRow],
        })),
        comments: result.comments.map(comment => ({ id: comment.id, author: comment.author, date: comment.date, text: comment.text })),
      }
    },
    presentCall: args => ({ card: 'generic', title: `Revise ${args.input}`, kind: 'edit', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_edit_workbook',
    description: 'Edit cells or rename sheets in an Excel workbook. Writes a new .xlsx copy and reports each changed cell; the input stays unchanged.',
    parameters: WORKBOOK_PARAMETERS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          operation: { type: 'string', const: 'edit_workbook', required: true },
          input: { type: 'string', required: true },
          output: { type: 'string', required: true },
          sheets: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                sheet: { type: 'string', required: true },
                rows: { type: 'integer', required: true },
                columns: { type: 'integer', required: true },
                usedRange: { type: 'string', required: true },
              },
            },
          },
          changes: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                op: { type: 'string', required: true },
                sheet: { type: 'string' },
                cell: { type: 'string' },
                before: { type: 'string' },
                after: { type: 'string' },
                name: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      checkParameterNames('office_edit_workbook', args, PARAMETER_NAMES)
      if (!args.input.endsWith('.xlsx') || !args.output.endsWith('.xlsx')) {
        throw new ToolArgsError(['invalid arguments: input and output must be .xlsx files'])
      }
      const isSheetList = args.list_sheets === true
      const hasRename = args.name !== undefined
      const editValues = [args.value, args.number, args.formula].filter(candidate => candidate !== undefined)
      const hasCellEdit = args.cell !== undefined && editValues.length === 1
      if (!isSheetList && hasRename === hasCellEdit) {
        throw new ToolArgsError(['invalid arguments: provide name to rename a sheet, or cell with exactly one of value, number, formula'])
      }
      if (hasRename && args.sheet === undefined) {
        throw new ToolArgsError(['invalid arguments: renaming a sheet requires sheet'])
      }
      if (exec.agent === undefined) {
        throw new ToolContextUnavailableError('cannot edit a workbook: Office tools run only in an Agent step')
      }
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const { target, info } = await readableInput(ctx, args.input, { cwd, signal: exec.signal })
      await authorizeContent(ctx, target, info, exec.signal)
      const operation = isSheetList
        ? { op: 'list_sheets' as const }
        : hasRename
          ? { op: 'rename_sheet' as const, sheet: args.sheet as string, name: args.name as string }
          : {
            op: 'set_cell' as const,
            ...args.sheet === undefined ? {} : { sheet: args.sheet },
            cell: args.cell as string,
            ...args.formula !== undefined
              ? { formula: args.formula }
              : args.number !== undefined ? { value: args.number } : { value: args.value as string },
          }
      const result = await runOfficeWorkbook(resolveOfficePython(), {
        input: resolve(cwd, args.input),
        output: resolve(cwd, args.output),
        operations: [operation],
      })
      return {
        operation: 'edit_workbook' as const,
        input: args.input,
        output: args.output,
        sheets: result.sheets.map(sheet => ({ sheet: sheet.sheet, rows: sheet.rows, columns: sheet.columns, usedRange: sheet.usedRange })),
        changes: result.changes.map(change => ({
          op: change.op,
          ...change.sheet === undefined ? {} : { sheet: change.sheet },
          ...change.cell === undefined ? {} : { cell: change.cell },
          ...change.before == null ? {} : { before: change.before },
          ...change.after == null ? {} : { after: change.after },
          ...change.name === undefined ? {} : { name: change.name },
        })),
      }
    },
    presentCall: args => ({ card: 'generic', title: `Edit ${args.input}`, kind: 'edit', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_edit_presentation',
    description: 'Replace text across slides or set one shape text in a PowerPoint presentation. Writes a new .pptx copy and reports each changed shape; the input stays unchanged.',
    parameters: PRESENTATION_PARAMETERS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          operation: { type: 'string', const: 'edit_presentation', required: true },
          shapes: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              slide: { type: 'integer', required: true },
              shape: { type: 'integer', required: true },
              text: { type: 'string', required: true },
            },
          } },
          input: { type: 'string', required: true },
          output: { type: 'string', required: true },
          changes: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                op: { type: 'string', required: true },
                slide: { type: 'integer', required: true },
                shape: { type: 'integer', required: true },
                before: { type: 'string', required: true },
                after: { type: 'string', required: true },
              },

            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      checkParameterNames('office_edit_presentation', args, PARAMETER_NAMES)
      if (!args.input.endsWith('.pptx') || !args.output.endsWith('.pptx')) {
        throw new ToolArgsError(['invalid arguments: input and output must be .pptx files'])
      }
      const isList = args.list_shapes === true
      const hasFind = args.find !== undefined
      const hasTargeted = args.slide !== undefined && args.shape !== undefined && args.text !== undefined
      if (isList ? hasFind || hasTargeted : hasFind === hasTargeted) {
        throw new ToolArgsError(['invalid arguments: provide list_shapes, find, or slide with shape and text'])
      }
      if (exec.agent === undefined) {
        throw new ToolContextUnavailableError('cannot edit a presentation: Office tools run only in an Agent step')
      }
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const { target, info } = await readableInput(ctx, args.input, { cwd, signal: exec.signal })
      await authorizeContent(ctx, target, info, exec.signal)
      const operation = isList
        ? { op: 'list_shapes' as const }
        : hasFind
          ? { op: 'replace_text' as const, find: args.find as string, ...args.replace === undefined ? {} : { replace: args.replace } }
          : { op: 'set_text' as const, slide: args.slide as number, shape: args.shape as number, text: args.text as string }
      const result = await runOfficePresentation(resolveOfficePython(), {
        input: resolve(cwd, args.input),
        output: resolve(cwd, args.output),
        operations: [operation],
      })
      return {
        operation: 'edit_presentation' as const,
        input: args.input,
        output: args.output,
        changes: result.changes.map(change => ({
          op: change.op,
          slide: change.slide,
          shape: change.shape,
          before: change.before,
          after: change.after,
        })),
        shapes: result.shapes.map(shape => ({ slide: shape.slide, shape: shape.shape, text: shape.text })),
      }
    },
    presentCall: args => ({ card: 'generic', title: `Edit ${args.input}`, kind: 'edit', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_pdf',
    description: 'Merge PDFs, extract a page selection into a new PDF, or extract text. Input files stay unchanged.',
    parameters: PDF_PARAMETERS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          operation: { type: 'string', const: 'pdf', required: true },
          mode: { type: 'string', enum: ['merge', 'extract', 'text', 'rotate'], required: true },
          input: { type: 'string', required: true },
          output: { type: 'string' },
          pages: { type: 'array', items: { type: 'integer' } },
          pageCount: { type: 'integer' },
          text: { type: 'string' },
          truncated: { type: 'boolean' },
          emptyPages: { type: 'array', items: { type: 'integer' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      checkParameterNames('office_pdf', args, PARAMETER_NAMES)
      if (!args.input.endsWith('.pdf')) throw new ToolArgsError(['invalid arguments: input must be a .pdf file'])
      const isText = args.text === true
      const hasExtra = Array.isArray(args.extra) && args.extra.length > 0
      const hasPages = args.pages !== undefined
      const isRotate = args.angle !== undefined
      if (isRotate ? isText || hasExtra : [isText, hasExtra, hasPages].filter(Boolean).length !== 1) {
        throw new ToolArgsError(['invalid arguments: provide exactly one of text, extra, or pages'])
      }
      if (!isText && (args.output === undefined || !args.output.endsWith('.pdf'))) {
        throw new ToolArgsError(['invalid arguments: output must be a .pdf file unless text is requested'])
      }
      if (exec.agent === undefined) {
        throw new ToolContextUnavailableError('cannot read a PDF: Office tools run only in an Agent step')
      }
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const { target, info } = await readableInput(ctx, args.input, { cwd, signal: exec.signal })
      await authorizeContent(ctx, target, info, exec.signal)
      const extras = (args.extra ?? []) as string[]
      for (const extra of extras) {
        const resolved = await readableInput(ctx, extra, { cwd, signal: exec.signal })
        await authorizeContent(ctx, resolved.target, resolved.info, exec.signal)
      }
      const result = await runOfficePdf(resolveOfficePython(), {
        mode: isText ? 'text' : hasExtra ? 'merge' : isRotate ? 'rotate' : 'extract',
        ...isRotate ? { angle: args.angle as number } : {},
        input: resolve(cwd, args.input),
        ...args.output === undefined ? {} : { output: resolve(cwd, args.output) },
        ...args.pages === undefined ? {} : { pages: args.pages },
        ...hasExtra ? { extra: extras.map(extra => resolve(cwd, extra)) } : {},
      })
      return {
        operation: 'pdf' as const,
        mode: result.mode,
        input: args.input,
        ...args.output === undefined ? {} : { output: args.output },
        ...result.pages == null ? {} : { pages: [...result.pages] },
        ...result.pageCount === undefined ? {} : { pageCount: result.pageCount },
        ...result.text === undefined ? {} : { text: result.text },
        ...result.truncated === undefined ? {} : { truncated: result.truncated },
        ...result.emptyPages === undefined ? {} : { emptyPages: [...result.emptyPages] },
      }
    },
    presentCall: args => ({ card: 'generic', title: `Read ${args.input}`, kind: 'read', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_analyze_data',
    description: 'Compute descriptive statistics and grouped summaries for CSV or Excel data. The tool performs the arithmetic; report its numbers instead of estimating them.',
    parameters: DATA_PARAMETERS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          operation: { type: 'string', const: 'analyze_data', required: true },
          input: { type: 'string', required: true },
          rows: { type: 'integer', required: true },
          columns: { type: 'array', items: { type: 'string' }, required: true },
          missing: { type: 'object', additionalProperties: true, required: true },
          dtypes: { type: 'object', additionalProperties: true, required: true },
          numeric: { type: 'object', additionalProperties: true, required: true },
          grouped: { type: 'object', additionalProperties: true },
          correlations: { type: 'object', additionalProperties: true },
          regression: {
            type: 'object', additionalProperties: false,
            properties: {
              x: { type: 'string', required: true },
              y: { type: 'string', required: true },
              rows: { type: 'integer', required: true },
              slope: { type: 'number', required: true },
              intercept: { type: 'number', required: true },
              r2: { type: 'number', required: true },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      checkParameterNames('office_analyze_data', args, PARAMETER_NAMES)
      if (!/\.(?:csv|xlsx|xlsm|xls)$/i.test(args.input)) {
        throw new ToolArgsError(['invalid arguments: input must be a CSV or Excel file'])
      }
      if (exec.agent === undefined) {
        throw new ToolContextUnavailableError('cannot analyze data: Office tools run only in an Agent step')
      }
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const { target, info } = await readableInput(ctx, args.input, { cwd, signal: exec.signal })
      await authorizeContent(ctx, target, info, exec.signal)
      const result = await runOfficeData(resolveOfficePython(), {
        input: resolve(cwd, args.input),
        ...args.sheet === undefined ? {} : { sheet: args.sheet },
        ...args.groupBy === undefined ? {} : { groupBy: args.groupBy },
        ...args.metric === undefined ? {} : { metric: args.metric },
        ...args.top === undefined ? {} : { top: args.top },
        ...args.x === undefined ? {} : { x: args.x },
        ...args.y === undefined ? {} : { y: args.y },
      })
      return {
        operation: 'analyze_data' as const,
        input: args.input,
        rows: result.rows,
        columns: [...result.columns],
        missing: { ...result.missing },
        dtypes: { ...result.dtypes },
        numeric: result.numeric,
        ...result.grouped === undefined ? {} : { grouped: result.grouped },
        ...result.correlations === undefined ? {} : { correlations: result.correlations },
        ...result.regression === undefined ? {} : { regression: result.regression },
      }
    },
    presentCall: args => ({ card: 'generic', title: `Analyze ${args.input}`, kind: 'read', locations: [{ path: args.input }] }),
  }), { when })
  ctx.tools.register(defineTool({
    name: 'office_cross_check',
    description: 'Locate shared facts across several documents and report which files contain or miss each one, with source locations.',
    parameters: CROSS_CHECK_PARAMETERS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          operation: { type: 'string', const: 'cross_check', required: true },
          inputs: { type: 'array', items: { type: 'string' }, required: true },
          files: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                segments: { type: 'integer', required: true },
                chars: { type: 'integer', required: true },
              },
            },
          },
          terms: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                term: { type: 'string', required: true },
                occurrences: {
                  type: 'array', required: true,
                  items: {
                    type: 'object', additionalProperties: false,
                    properties: {
                      file: { type: 'string', required: true },
                      count: { type: 'integer', required: true },
                      locations: { type: 'array', items: { type: 'string' }, required: true },
                    },
                  },
                },
                missingIn: { type: 'array', items: { type: 'string' }, required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      checkParameterNames('office_cross_check', args, PARAMETER_NAMES)
      if (!Array.isArray(args.inputs) || args.inputs.length === 0 || args.inputs.length > 20) {
        throw new ToolArgsError(['invalid arguments: inputs must list 1 to 20 files'])
      }
      if (!Array.isArray(args.terms) || args.terms.length === 0 || args.terms.length > 50) {
        throw new ToolArgsError(['invalid arguments: terms must list 1 to 50 phrases'])
      }
      for (const term of args.terms) {
        if (typeof term !== 'string' || term.trim() === '') throw new ToolArgsError(['invalid arguments: terms must be non-empty strings'])
      }
      if (exec.agent === undefined) {
        throw new ToolContextUnavailableError('cannot cross-check documents: Office tools run only in an Agent step')
      }
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const inputs = args.inputs as string[]
      for (const input of inputs) {
        const { target, info } = await readableInput(ctx, input, { cwd, signal: exec.signal })
        await authorizeContent(ctx, target, info, exec.signal)
      }
      const absoluteInputs = new Map(inputs.map(input => [resolve(cwd, input), input]))
      const displayPath = (path: string): string => absoluteInputs.get(path) ?? path
      const result = await runOfficeCrossCheck(resolveOfficePython(), {
        inputs: inputs.map(input => resolve(cwd, input)),
        terms: args.terms as string[],
      })
      return {
        operation: 'cross_check' as const,
        inputs,
        files: result.files.map(file => ({ path: displayPath(file.path), segments: file.segments, chars: file.chars })),
        terms: result.terms.map(term => ({
          term: term.term,
          occurrences: term.occurrences.map(occurrence => ({
            file: displayPath(occurrence.file), count: occurrence.count, locations: [...occurrence.locations],
          })),
          missingIn: term.missingIn.map(displayPath),
        })),
      }
    },
    presentCall: args => ({
      card: 'generic', title: `Cross-check ${(args.inputs as string[] | undefined)?.length ?? 0} files`, kind: 'read',
      locations: ((args.inputs as string[] | undefined) ?? []).map(path => ({ path })),
    }),
  }), { when })
}

/**
 * Resolve the calling Agent and the current Office service, then authorize the read before a cache lookup. A missing
 * service fails before any filesystem access.
 */
async function prepareInput(ctx: Context, exec: ToolExecution, operation: OfficeOperationName, input: string) {
  const { agent, signal } = exec
  // Conditional registrations execute only through a step tool set, which the calling Agent resolves.
  if (agent === undefined) throw new ToolContextUnavailableError(`cannot ${operation} "${input}": Office tools run only in an Agent step`)
  const kit = ctx.get('officeKit')
  if (kit === undefined) {
    throw officeFailure(operation, input, new OfficeKitError('unavailable', 'The document converter is unavailable.'))
  }
  const cwd = await ctx.workingDirectory.ensure(agent, signal)
  const { target, info } = await readableInput(ctx, input, { cwd, signal })
  try {
    await authorizeContent(ctx, target, info, signal)
  } catch (error) { throw officeFailure(operation, target.displayPath, error) }
  return { agent, kit, target, source: officeSource(ctx, agent, target, info) }
}

/** Resolve an input through the filesystem backend and require a regular file. */
async function readableInput(
  ctx: Context, path: string, options: { cwd: string; signal: AbortSignal },
): Promise<{ target: FsTarget; info: FsInfo }> {
  const target = await ctx.fs.resolve(path, options)
  const info = await ctx.fs.stat(target, options.signal)
  if (info === undefined) throw new FsError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND')
  if (info.type !== 'file') throw new FsError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
  return { target, info }
}

/** Refuse a source whose type or version differs from its authorizing stat. */
async function assertUnchanged(ctx: Context, target: FsTarget, info: FsInfo, signal: AbortSignal): Promise<void> {
  const current = await ctx.fs.stat(target, signal)
  if (current?.type !== 'file' || current.version !== info.version) throw new OfficeKitError('source-changed', 'The source changed.')
}

/**
 * Confirm this call may read the source content before the Office service can answer from its cache, which skips the
 * deferred read. Reads one byte, then refuses a source changed since its authorizing stat.
 */
async function authorizeContent(ctx: Context, target: FsTarget, info: FsInfo, signal: AbortSignal): Promise<void> {
  await ctx.fs.readByteRange(target, { offset: 0, length: 1 }, signal)
  await assertUnchanged(ctx, target, info, signal)
}

/** A deferred bounded read that refuses a source changed since its authorizing stat. */
function officeSource(ctx: Context, agent: Agent, target: FsTarget, info: FsInfo): OfficeKitSource {
  return {
    key: brandString<OfficeSourceKey>(JSON.stringify([agent.session.id, ctx.fs.processPath(target)])),
    version: info.version,
    ...info.size === undefined ? {} : { bytes: info.size },
    async read(signal, maxBytes) {
      await assertUnchanged(ctx, target, info, signal)
      const bytes = await ctx.fs.readBytes(target, signal, maxBytes).catch((cause: unknown) => {
        if (codeOf(cause) !== 'FS_TOO_LARGE') throw cause
        throw new OfficeKitError('input-too-large', 'The source exceeds the reserved byte capacity.', { cause })
      })
      await assertUnchanged(ctx, target, info, signal)
      return { bytes, version: info.version }
    },
  }
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/**
 * Model-facing failure for a classified Office service error, with the matching `OfficeToolError` code and the
 * service error as `cause`; other failures pass through unchanged.
 */
function officeFailure(verb: string, path: string, error: unknown): unknown {
  if (!(error instanceof OfficeKitError)) return error
  const hint = error.code === 'unavailable'
    ? ' Tell the user this operation is unavailable, or retry later if the cause may be temporary; do not substitute system soffice, npx, or another converter.'
    : error.code === 'busy' ? ' Retry after other document operations finish.'
      : error.code === 'output-too-large' && verb === 'render' ? ' Select fewer pages, a smaller range, or a lower dpi.' : ''
  return new OfficeToolError(`cannot ${verb} "${path}": ${error.message}${hint}`, OFFICE_KIT_FAILURE_CODES[error.code], { cause: error })
}

/**
 * Require the calling model route to declare image input. The route is the Session's latest request header
 * configuration, falling back to the agent options; a model whose capability is unknown is refused.
 */
async function assertRenderRoute(ctx: Context, agent: Agent, signal: AbortSignal, displayPath: string): Promise<void> {
  const llm = ctx.get('llm')
  const header = agent.session.requestHeader()?.config
  const model = header?.model ?? agent.options.model
  const provider = header?.provider ?? agent.options.provider
  if (llm === undefined || provider === undefined || model === undefined) {
    throw new ToolContextUnavailableError(`cannot render "${displayPath}": the current model route could not be resolved`)
  }
  const { inputModalities = [] } = await llm.resolveModelInfo(provider, model, signal)
  if (!inputModalities.includes('image')) {
    throw new OfficeToolError(`cannot render "${displayPath}": model "${model}" does not accept images`, 'MODEL_DOES_NOT_SUPPORT_IMAGES')
  }
}

async function render(
  ctx: Context, kit: OfficeKit, config: Config, agent: Agent, signal: AbortSignal, args: OfficeRenderArgs, target: FsTarget,
  source: OfficeKitSource,
): Promise<OfficeRenderValue> {
  const path = ctx.fs.processPath(target)
  const attachments = ctx.get('attachments')
  if (attachments === undefined) {
    throw new ToolContextUnavailableError(`cannot render "${target.displayPath}": no attachment service is mounted`)
  }
  await assertRenderRoute(ctx, agent, signal, target.displayPath)
  const limits = attachments.imageLimits
  let result
  try {
    result = await kit.renderImages({
      // `inputFamily` admitted the extension.
      extension: extensionOf(args.input) as OfficeImageInputExtension,
      source,
      ...args.pages === undefined ? {} : { pages: args.pages },
      ...args.sheet === undefined ? {} : { sheet: args.sheet },
      ...args.range === undefined ? {} : { range: args.range },
      ...args.dpi === undefined ? {} : { dpi: args.dpi },
      maxImages: Math.min(config.maxImages, limits.maxImagesPerMessage),
      maxPixels: Math.min(config.maxImagePixels, limits.maxImagePixels),
      maxDimension: Math.min(config.maxImageDimension, limits.maxImageDimension),
      maxBytes: Math.min(config.maxImageBytes, limits.maxMessageImageBytes),
    }, signal)
  } catch (error) { throw officeFailure('render', target.displayPath, error) }
  const oversized = result.images.find(image => image.png.byteLength > limits.maxImageBytes)
  if (oversized !== undefined) {
    throw new OfficeToolError(`cannot render "${target.displayPath}": an image exceeds the ${limits.maxImageBytes}-byte image limit; select a smaller range or a lower dpi`, 'OFFICE_OUTPUT_TOO_LARGE')
  }
  const stem = basename(target.displayPath)
  let refs: readonly ImageAttachmentRef[]
  try {
    refs = await attachments.saveImages(result.images.map((image, index) => ({
      data: image.png, mediaType: 'image/png' as const, name: `${stem}-${index + 1}.png`,
    })))
  } catch (error) {
    if (!attachments.isAttachmentError(error)) throw error
    throw new AttachmentError(`cannot render "${target.displayPath}": ${error.message}`, error.code, { cause: error })
  }
  return {
    operation: 'render', path, pageCount: result.pageCount, dpi: result.dpi, missingFonts: result.missingFonts,
    images: result.images.map((image, index) => {
      // saveImages returns one reference per input, in input order.
      const ref = refs[index] as ImageAttachmentRef
      const { mediaType } = ref
      // Normalization of a PNG yields PNG, JPEG, or WebP; a GIF is an attachment service defect.
      if (mediaType === 'image/gif') throw new Error(`cannot render "${target.displayPath}": the attachment service stored a rendered PNG as GIF`)
      return {
        ...image.page === undefined ? {} : { page: image.page },
        ...image.sheet === undefined ? {} : { sheet: image.sheet },
        ...image.range === undefined ? {} : { range: image.range },
        attachmentId: ref.attachmentId, mediaType, bytes: ref.bytes, width: ref.width, height: ref.height,
        ...ref.originalDimensions === undefined ? {} : { originalDimensions: { ...ref.originalDimensions } },
      }
    }),
  }
}

/**
 * Output-store owner for a conversion: the root Session of the caller's subagent tree, so a subagent's output stays
 * until the conversation that delegated it ends. Without the `subagents` service every Agent is its own root, and a
 * caller whose tree root is already disposed owns its output itself.
 */
function outputOwner(ctx: Context, agent: Agent): string {
  const subagents = ctx.get('subagents')
  if (subagents === undefined) return agent.session.id
  try {
    return subagents.rootOf(agent).session.id
  } catch (error) {
    // A disposed tree root can no longer release outputs; the calling Session releases them instead.
    if (error instanceof SubagentError && error.code === 'UNAUTHORIZED') return agent.session.id
    throw error
  }
}

async function convertFile<Operation extends 'convert' | 'recalculate'>(
  ctx: Context, kit: OfficeKit, agent: Agent, signal: AbortSignal, operation: Operation,
  args: (OfficeConvertArgs | OfficeRecalculateArgs) & { format: OfficeFileFormats[Operation] },
  target: FsTarget, source: OfficeKitSource,
): Promise<OfficeFileValue<Operation>> {
  const { format } = args
  if (ctx.fs.processPathFromHostPath(kit.outputDirectory) === undefined) {
    throw new OfficeToolError(`cannot ${operation} "${target.displayPath}": converted files are not available when the workspace is on a remote host`, 'OFFICE_UNSUPPORTED_REMOTE_WORKSPACE')
  }
  const extension = extensionOf(args.input)
  const stem = basename(target.displayPath).replace(/\.[^.]*$/u, '')
  const output = { owner: outputOwner(ctx, agent), name: `${stem}.${format}` }
  let result
  try {
    result = operation === 'convert'
      ? await kit.convertTo({
        // `inputFamily` and `checkConversionArguments` admitted both extensions.
        extension: extension as OfficeDocumentExtension,
        format,
        ...'sheet' in args ? { sheet: args.sheet } : {},
        source, output,
      }, signal)
      : await kit.recalculate({
        extension: extension as OfficeWorkbookExtension,
        // The office_recalculate schema admitted only recalculation formats.
        format: format as OfficeRecalculateArgs['format'],
        source, output,
      }, signal)
  } catch (error) { throw officeFailure(operation, target.displayPath, error) }
  return {
    operation, path: ctx.fs.processPath(target),
    // The output directory check above established that this execution world reads Host files.
    file: ctx.fs.processPathFromHostPath(result.path) as string,
    format, bytes: result.bytes,
    ...result.pageCount === undefined ? {} : { pageCount: result.pageCount },
    missingFonts: result.missingFonts,
  }
}
