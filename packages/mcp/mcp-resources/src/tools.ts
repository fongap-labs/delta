/**
 * Three shared tools adapt model arguments to scoped resource operations.
 *
 * @module @deepseek-ai/dsh-mcp-resources
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { McpResourceRequest } from './index.ts'
import { renderResourceResult } from './render.ts'

type RequestResource = (server: string, request: McpResourceRequest, exec: ToolExecution) => Promise<JsonValue>

export function disposeRegisteredTools(disposers: Array<() => void | Promise<void>>): Promise<void> {
  const pending: Promise<void>[] = []
  const failures: unknown[] = []
  for (let index = disposers.length - 1; index >= 0; index -= 1) {
    try {
      const dispose = disposers[index]
      if (dispose === undefined) continue
      pending.push(Promise.resolve(dispose()))
    } catch (error) {
      failures.push(error)
    }
  }
  return Promise.allSettled(pending).then((results) => {
    const rejected = results.find(result => result.status === 'rejected')
    if (failures.length > 0) throw failures[0]
    if (rejected?.status === 'rejected') throw rejected.reason
  })
}

const listParameters = {
  server: { type: 'string', required: true, description: 'Configured MCP server name.' },
  cursor: { type: 'string', description: 'Continuation cursor returned by this server.' },
} as const

const output = {
  schema: { type: 'json' } as const,
  render: (args: { server: string }, value: JsonValue) => renderResourceResult(args.server, value),
}

/**
 * Register resource operations in the consumer's tool scope.
 * @param ctx - context owning the tool registrations.
 * @param request - caller-aware resource operation.
 * @returns the effect disposer that removes all tools synchronously and waits for active calls.
 */
export function registerResourceTools(ctx: Context, request: RequestResource): () => void | Promise<void> {
  // All three tools are read-only and parallel-safe; `McpResourceProvider.request` settles concurrent requests independently.
  const dispose = ctx.effect(function* () {
    const disposers: Array<() => void> = []
    try {
      disposers.push(ctx.tools.register(defineTool({
        name: 'list_mcp_resources',
        description: 'List resources available from an MCP server.',
        parameters: listParameters,
        output,
        isConcurrencySafe: () => true,
        execute: (args, exec) => request(args.server, {
          method: 'resources/list', ...args.cursor === undefined ? {} : { cursor: args.cursor },
        }, exec),
      })))
      disposers.push(ctx.tools.register(defineTool({
        name: 'list_mcp_resource_templates',
        description: 'List parameterized resource URI templates from an MCP server.',
        parameters: listParameters,
        output,
        isConcurrencySafe: () => true,
        execute: (args, exec) => request(args.server, {
          method: 'resources/templates/list', ...args.cursor === undefined ? {} : { cursor: args.cursor },
        }, exec),
      })))
      disposers.push(ctx.tools.register(defineTool({
        name: 'read_mcp_resource',
        description: 'Read an MCP resource by URI from the named server. Use a listed URI or an expanded resource template.',
        parameters: {
          server: listParameters.server,
          uri: { type: 'string', required: true, description: 'Resource URI to read.' },
        },
        output,
        isConcurrencySafe: () => true,
        execute: (args, exec) => request(args.server, { method: 'resources/read', uri: args.uri }, exec),
      })))
    } catch (error) {
      yield () => disposeRegisteredTools(disposers)
      throw error
    }
    yield () => disposeRegisteredTools(disposers)
  }, 'mcpResources.resourceTools')
  return dispose
}
