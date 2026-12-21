/**
 * Minimal OpenAPI 3.0/3.1 document model: parsing, local reference resolution,
 * and operation listing. Only the fields this package consumes are modelled;
 * unknown fields are preserved untouched by the parser.
 * @module @deepseek-ai/dsh-openapi/document
 */

/** HTTP methods an OpenAPI path item may declare. */
export const OPENAPI_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const

/** One HTTP method an OpenAPI path item declares operations for. */
export type OpenApiMethod = typeof OPENAPI_METHODS[number]

/** Schema object subset used by parameters, request bodies, and responses. */
export interface OpenApiSchema {
  readonly $ref?: string
  readonly type?: string
  readonly format?: string
  readonly description?: string
  readonly enum?: readonly unknown[]
  readonly default?: unknown
  readonly items?: OpenApiSchema
  readonly properties?: Readonly<Record<string, OpenApiSchema>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean | OpenApiSchema
  readonly oneOf?: readonly OpenApiSchema[]
  readonly anyOf?: readonly OpenApiSchema[]
  readonly allOf?: readonly OpenApiSchema[]
}

/** One operation parameter. */
export interface OpenApiParameter {
  readonly name?: string
  readonly in?: string
  readonly required?: boolean
  readonly description?: string
  readonly schema?: OpenApiSchema
}

/** Request body media types keyed by content type. */
export interface OpenApiRequestBody {
  readonly required?: boolean
  readonly description?: string
  readonly content?: Readonly<Record<string, { readonly schema?: OpenApiSchema }>>
}

/** One response declaration. */
export interface OpenApiResponse {
  readonly description?: string
  readonly content?: Readonly<Record<string, { readonly schema?: OpenApiSchema }>>
}

/** Security requirement list: scheme name to required scopes. */
export type OpenApiSecurityRequirement = Readonly<Record<string, readonly string[]>>

/** One operation on a path. */
export interface OpenApiOperation {
  readonly operationId?: string
  readonly summary?: string
  readonly description?: string
  readonly tags?: readonly string[]
  readonly parameters?: readonly OpenApiParameter[]
  readonly requestBody?: OpenApiRequestBody
  readonly responses?: Readonly<Record<string, OpenApiResponse>>
  readonly security?: readonly OpenApiSecurityRequirement[]
  readonly deprecated?: boolean
}

/** One path item, holding its operations and shared parameters. */
export type OpenApiPathItem = {
  readonly parameters?: readonly OpenApiParameter[]
} & { readonly [method in OpenApiMethod]?: OpenApiOperation }

/** Security scheme subset used to describe authentication requirements. */
export interface OpenApiSecurityScheme {
  readonly type?: string
  readonly scheme?: string
  readonly in?: string
  readonly name?: string
  readonly bearerFormat?: string
  readonly flows?: Readonly<Record<string, {
    readonly authorizationUrl?: string
    readonly tokenUrl?: string
    readonly scopes?: Readonly<Record<string, string>>
  }>>
}

/** A parsed OpenAPI document. */
export interface OpenApiDocument {
  readonly openapi: string
  readonly info: { readonly title: string; readonly version?: string; readonly description?: string }
  readonly servers?: readonly { readonly url: string; readonly description?: string }[]
  readonly paths: Readonly<Record<string, OpenApiPathItem>>
  readonly components?: {
    readonly schemas?: Readonly<Record<string, OpenApiSchema>>
    readonly securitySchemes?: Readonly<Record<string, OpenApiSecurityScheme>>
  }
  readonly security?: readonly OpenApiSecurityRequirement[]
}

/** One listed operation with its address. */
export interface OpenApiOperationEntry {
  readonly method: OpenApiMethod
  readonly path: string
  readonly operation: OpenApiOperation
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate one untrusted value as an OpenAPI 3.0/3.1 document.
 * @param value - parsed JSON (or any untrusted value).
 * @returns the validated document.
 * @throws Error naming the first unsupported or missing field.
 */
export function parseOpenApiDocument(value: unknown): OpenApiDocument {
  if (!isRecord(value)) throw new Error('openapi: document must be an object')
  const version = value.openapi
  if (typeof version !== 'string' || !/^3\.[01]\.\d+$/u.test(version)) {
    throw new Error(`openapi: unsupported version ${JSON.stringify(version)}; supported versions are 3.0.x and 3.1.x`)
  }
  const info = value.info
  if (!isRecord(info) || typeof info.title !== 'string' || info.title.trim() === '') {
    throw new Error('openapi: info.title is required')
  }
  const paths = value.paths
  if (!isRecord(paths)) throw new Error('openapi: paths object is required')
  return value as unknown as OpenApiDocument
}

/**
 * Follow one local `#/components/...` reference until it reaches a concrete schema.
 * @param document - parsed document owning the components.
 * @param schema - schema that may be a reference.
 * @returns the resolved schema; a remote reference or a reference cycle throws.
 */
export function resolveLocalRef(document: OpenApiDocument, schema: OpenApiSchema): OpenApiSchema {
  const seen = new Set<string>()
  let current = schema
  while (current.$ref !== undefined) {
    const reference = current.$ref
    if (!reference.startsWith('#/')) {
      throw new Error(`openapi: remote or non-local reference ${JSON.stringify(reference)} is not supported`)
    }
    if (seen.has(reference)) throw new Error(`openapi: reference cycle at ${JSON.stringify(reference)}`)
    seen.add(reference)
    const segments = reference.slice(2).split('/').map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
    let node: unknown = document
    for (const segment of segments) {
      if (!isRecord(node)) throw new Error(`openapi: reference ${JSON.stringify(reference)} does not resolve`)
      node = node[segment]
    }
    if (!isRecord(node)) throw new Error(`openapi: reference ${JSON.stringify(reference)} does not resolve to an object`)
    current = node
  }
  return current
}

/**
 * List every non-deprecated operation of a document in path order.
 * @param document - parsed document.
 * @returns operations with their method and path.
 */
export function listOpenApiOperations(document: OpenApiDocument): OpenApiOperationEntry[] {
  const entries: OpenApiOperationEntry[] = []
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of OPENAPI_METHODS) {
      const operation = item[method]
      if (operation === undefined || operation.deprecated === true) continue
      entries.push({ method, path, operation })
    }
  }
  return entries
}
