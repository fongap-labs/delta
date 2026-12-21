/**
 * Convert one listed OpenAPI operation into an Agent-callable tool definition:
 * a stable name, a bounded description, and Delta parameter schemas derived
 * from the operation's parameters and JSON request body.
 * @module @deepseek-ai/dsh-openapi/tool
 */

import type { ParameterPropertySpec, ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import {
  resolveLocalRef,
  type OpenApiDocument,
  type OpenApiMethod,
  type OpenApiOperationEntry,
  type OpenApiSchema,
} from './document.ts'

/** Longest accepted tool name. */
const MAX_NAME_LENGTH = 64

/** Longest description kept for one tool. */
const MAX_DESCRIPTION_LENGTH = 2_000

/** One Agent-callable tool produced from an OpenAPI operation. */
export interface OpenApiToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: ParameterSchemaSpec
  readonly method: OpenApiMethod
  readonly path: string
}

/**
 * Stable tool name: the sanitized `operationId`, or a method-and-path slug.
 * @param entry - listed operation.
 * @returns a name of letters, digits, `_` and `-` only.
 */
export function openApiToolName(entry: OpenApiOperationEntry): string {
  const raw = entry.operation.operationId ?? `${entry.method}_${entry.path}`
  const name = raw.replace(/[^A-Za-z0-9_-]+/gu, '_').replace(/__+/gu, '_').replace(/^_+|_+$/gu, '').slice(0, MAX_NAME_LENGTH)
  return name === '' ? 'openapi_operation' : name
}

/**
 * Describe one operation for the model.
 * @param entry - listed operation.
 * @returns summary or operationId, the method and path, and the trimmed description.
 */
export function openApiToolDescription(entry: OpenApiOperationEntry): string {
  const head = `${entry.method.toUpperCase()} ${entry.path}`
  const title = entry.operation.summary ?? entry.operation.operationId ?? 'OpenAPI operation'
  const detail = entry.operation.description === undefined ? '' : ` ${entry.operation.description}`
  return `${title} (${head}).${detail}`.trim().slice(0, MAX_DESCRIPTION_LENGTH)
}

/**
 * Convert one schema object into the enforced Delta value schema subset.
 * Unsupported constructs degrade to an unconstrained JSON value.
 * @param document - parsed document owning the components.
 * @param schema - schema to convert.
 * @returns the Delta value schema.
 */
export function schemaToValueSpec(document: OpenApiDocument, schema: OpenApiSchema): ValueSchemaSpec {
  const resolved = resolveLocalRef(document, schema)
  const description = resolved.description === undefined ? {} : { description: resolved.description }
  if (resolved.enum !== undefined && resolved.enum.length > 0) {
    if (resolved.enum.every(value => typeof value === 'string')) return { type: 'string', enum: resolved.enum, ...description }
    if (resolved.enum.every(value => typeof value === 'number')) return { type: 'number', enum: resolved.enum, ...description }
  }
  switch (resolved.type) {
    case 'string':
      return { type: 'string', ...description }
    case 'integer':
      return { type: 'integer', ...description }
    case 'number':
      return { type: 'number', ...description }
    case 'boolean':
      return { type: 'boolean', ...description }
    case 'array':
      return {
        type: 'array',
        ...(resolved.items === undefined ? {} : { items: schemaToValueSpec(document, resolved.items) }),
        ...description,
      }
    case 'object': {
      const required = new Set(resolved.required ?? [])
      const properties: Record<string, ParameterPropertySpec> = {}
      for (const [name, property] of Object.entries(resolved.properties ?? {})) {
        const spec = schemaToValueSpec(document, property)
        properties[name] = required.has(name) ? { ...spec, required: true } : spec
      }
      return { type: 'object', properties, additionalProperties: false, ...description }
    }
    default:
      return { type: 'json', ...description }
  }
}

/**
 * Collect the operation's parameters and JSON request body as Delta tool parameters.
 * Path parameters are always required; body fields stay under one `body` property.
 * @param document - parsed document owning the components.
 * @param entry - listed operation.
 * @returns the parameter schema.
 */
export function openApiToolParameters(document: OpenApiDocument, entry: OpenApiOperationEntry): ParameterSchemaSpec {
  const parameters: Record<string, ParameterPropertySpec> = {}
  for (const parameter of entry.operation.parameters ?? []) {
    if (parameter.name === undefined || parameter.schema === undefined) continue
    const spec = schemaToValueSpec(document, parameter.schema)
    parameters[parameter.name] = parameter.in === 'path' || parameter.required === true ? { ...spec, required: true } : spec
  }
  const requestBody = entry.operation.requestBody
  const bodySchema = requestBody?.content?.['application/json']?.schema
  if (bodySchema !== undefined) {
    const spec = schemaToValueSpec(document, bodySchema)
    parameters.body = requestBody?.required === true ? { ...spec, required: true } : spec
  }
  return parameters
}

/**
 * Build one complete tool definition from a listed operation.
 * @param document - parsed document owning the components.
 * @param entry - listed operation.
 * @returns the tool name, description, parameters, and operation address.
 */
export function openApiToolDefinition(document: OpenApiDocument, entry: OpenApiOperationEntry): OpenApiToolDefinition {
  return {
    name: openApiToolName(entry),
    description: openApiToolDescription(entry),
    parameters: openApiToolParameters(document, entry),
    method: entry.method,
    path: entry.path,
  }
}
