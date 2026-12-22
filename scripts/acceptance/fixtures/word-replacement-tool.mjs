/**
 * Replacement Word implementation for the W7 gate check.
 *
 * Registers the same `office_revise` contract from an independent plugin: it
 * drives the packaged Python engine into a staged file, validates the archive
 * and publishes it with one rename. The W7 assembly selects this plugin
 * instead of the product Office plugin, so only the plugin and the profile
 * configuration change while the framework, engine and contract stay fixed.
 */
import { spawnSync } from 'node:child_process'
import { closeSync, openSync, readSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(pathToFileURL(process.argv[1] ?? import.meta.url))
const { defineTool } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-tools')).href)

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

/** Packaged interpreter of the primary runtime. */
function resolvePython() {
  const runtime = process.env.DSH_PRIMARY_RUNTIME
  if (runtime === undefined) throw new Error('replacement Word tool needs DSH_PRIMARY_RUNTIME')
  return join(runtime, 'dependencies', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
}

/** Cordis plugin name. */
export const name = 'word-replacement-tool'
/** Tool registry dependency. */
export const inject = ['tools']

/** Register the replacement `office_revise` implementation. */
export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'office_revise',
    description: 'Replacement Word tracked-change implementation selected by the W7 gate assembly.',
    parameters: {
      input: { type: 'string', required: true, description: 'Word document to revise; never modified.' },
      output: { type: 'string', required: true, description: 'Destination .docx for the revised copy.' },
      find: { type: 'string', required: true, description: 'Exact text to match.' },
      replace: { type: 'string', required: true, description: 'Replacement text.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          implementation: { type: 'string', required: true },
          output: { type: 'string', required: true },
          revisions: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const scripts = process.env.DSH_OFFICE_SCRIPTS
      if (scripts === undefined) throw new Error('replacement Word tool needs DSH_OFFICE_SCRIPTS')
      const workspace = process.cwd()
      const destination = resolve(workspace, args.output)
      const staged = `${destination}.replacement-stage`
      const request = JSON.stringify({
        input: resolve(workspace, args.input),
        output: staged,
        author: 'Replacement',
        operations: [{ op: 'replace', find: args.find, replace: args.replace }],
      })
      try {
        const run = spawnSync(resolvePython(), ['-s', join(scripts, 'office_revision.py')], {
          input: request, encoding: 'utf8', timeout: 120_000, windowsHide: true,
        })
        if (run.status !== 0) throw new Error(`replacement engine failed (${String(run.status)}): ${(run.stderr ?? '').slice(0, 1000)}`)
        const info = statSync(staged)
        if (!info.isFile() || info.size === 0) throw new Error('replacement engine produced no output')
        const handle = openSync(staged, 'r')
        try {
          const header = Buffer.alloc(ZIP_MAGIC.length)
          if (readSync(handle, header, 0, header.length, 0) !== header.length || !header.equals(ZIP_MAGIC)) {
            throw new Error('replacement engine output is not a document archive')
          }
        } finally {
          closeSync(handle)
        }
        renameSync(staged, destination)
        const reply = JSON.parse(run.stdout.trim())
        return { implementation: 'replacement', output: args.output, revisions: reply.revisions ?? [] }
      } finally {
        rmSync(staged, { force: true })
      }
    },
  }))
}
