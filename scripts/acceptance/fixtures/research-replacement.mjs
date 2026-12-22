/**
 * Replacement Research implementation for the R-A07 gate check.
 *
 * Registers the same `research_evidence` tool contract from an independent
 * plugin file. The assembly selects this plugin instead of `@delta/research`,
 * so no Memory or DSH core source changes for the replacement.
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(pathToFileURL(process.argv[1] ?? import.meta.url))
const { defineTool } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-tools')).href)

/** Cordis plugin name. */
export const name = 'research-replacement'
/** Tool registry dependency. */
export const inject = ['tools']

/** Register the replacement research tool. */
export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'research_evidence',
    description: 'Replacement research evidence implementation selected by the R-A07 assembly.',
    parameters: {
      workspace_id: { type: 'string', required: true, description: 'Workspace ID.' },
      action: { type: 'string', enum: ['record', 'query', 'forget'], required: true, description: 'Action.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string', required: true },
          implementation: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute() {
      return { status: 'success', implementation: 'replacement' }
    },
  }))
}
