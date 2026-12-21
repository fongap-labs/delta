/**
 * Execute one planned OpenAPI operation over HTTP and shape its response.
 * Redirects are not followed, so a service cannot bounce the request into a
 * private target the planner would have refused.
 * @module @deepseek-ai/dsh-openapi/execute
 */

import type { OpenApiDocument, OpenApiOperationEntry, OpenApiSchema } from './document.ts'
import { buildOpenApiRequest, readOpenApiResponse, type OpenApiRequestOptions } from './request.ts'

/** One executed operation result. */
export interface OpenApiExecutionResult {
  readonly status: number
  readonly ok: boolean
  readonly schema: OpenApiSchema | undefined
  readonly value: unknown
}

/** Execution options: request shaping plus an injectable transport for tests. */
export interface OpenApiExecuteOptions extends OpenApiRequestOptions {
  /** Transport override; defaults to the global fetch. */
  readonly fetch?: typeof fetch
}

/**
 * Execute one operation against its service and shape the response.
 * @param document - parsed document.
 * @param entry - listed operation.
 * @param args - already validated tool arguments.
 * @param options - request options plus an optional transport.
 * @returns the status, success flag, declared schema, and parsed value.
 * @throws Error from planning (missing parameters, credentials, refused target) or the transport.
 */
export async function executeOpenApiOperation(
  document: OpenApiDocument,
  entry: OpenApiOperationEntry,
  args: Readonly<Record<string, unknown>>,
  options: OpenApiExecuteOptions = {},
): Promise<OpenApiExecutionResult> {
  const plan = buildOpenApiRequest(document, entry, args, options)
  const send = options.fetch ?? fetch
  const response = await send(plan.url, {
    method: plan.method,
    headers: plan.headers,
    ...(plan.body === undefined ? {} : { body: plan.body }),
    signal: AbortSignal.timeout(plan.timeoutMs),
    redirect: 'manual',
  })
  const text = await response.text()
  return { ...readOpenApiResponse(entry, response.status, text), ok: response.ok }
}
