/**
 * Plan one HTTP request for an OpenAPI operation: substitute path, query, and
 * header parameters, attach security-scheme credentials, serialize a JSON
 * body, bound the timeout, and refuse unsafe targets before any network call.
 * @module @deepseek-ai/dsh-openapi/request
 */

import type { OpenApiDocument, OpenApiOperationEntry, OpenApiSchema, OpenApiSecurityScheme } from './document.ts'

/** Default request timeout in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 30_000

/** Smallest accepted request timeout in milliseconds. */
export const MIN_TIMEOUT_MS = 1_000

/** Largest accepted request timeout in milliseconds. */
export const MAX_TIMEOUT_MS = 120_000

/** One credential for an operation's security scheme. */
export type OpenApiCredential =
  | { readonly type: 'apiKey'; readonly value: string }
  | { readonly type: 'bearer'; readonly value: string }
  | { readonly type: 'basic'; readonly username: string; readonly password: string }

/** One planned, not yet sent, HTTP request. */
export interface OpenApiRequestPlan {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  readonly timeoutMs: number
}

/** Options that shape one request plan. */
export interface OpenApiRequestOptions {
  /** Base URL overriding the document's first server URL. */
  readonly baseUrl?: string
  /** Request timeout in milliseconds, bounded to [1000, 120000]. */
  readonly timeoutMs?: number
  /** Credentials keyed by security scheme name. */
  readonly credentials?: Readonly<Record<string, OpenApiCredential>>
  /** Allow loopback and private-network targets; off by default to prevent SSRF. */
  readonly allowPrivateHosts?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Resolve the base URL: the caller override, else the document's first server.
 * @param document - parsed document.
 * @param override - explicit base URL.
 * @returns the base URL without a trailing slash.
 * @throws Error when neither source names one.
 */
export function openApiBaseUrl(document: OpenApiDocument, override?: string): string {
  const server = document.servers?.[0]?.url
  const base = override ?? server
  if (base === undefined || base.trim() === '') {
    throw new Error('openapi: the document declares no server URL; pass baseUrl explicitly')
  }
  let end = base.length
  while (end > 0 && base.charCodeAt(end - 1) === 47) end -= 1
  return base.slice(0, end)
}

/**
 * Refuse targets that enable server-side request forgery.
 * @param url - URL about to be requested.
 * @param allowPrivateHosts - whether loopback and private-network hosts are allowed.
 * @throws Error naming the refused part of the URL.
 */
export function assertAllowedTarget(url: URL, allowPrivateHosts = false): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`openapi: unsupported protocol ${JSON.stringify(url.protocol)}; only http and https are allowed`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('openapi: credentials in the URL are not allowed')
  }
  if (allowPrivateHosts) return
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  if (host === '' || host === 'localhost' || host.endsWith('.localhost')) {
    throw new Error(`openapi: refusing loopback target ${JSON.stringify(url.hostname)}`)
  }
  const isIpv4Private = /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(host)
  const isIpv6Private = host === '::1' || /^f[cd]/iu.test(host) || /^fe80:/iu.test(host)
  const isIpLiteral = /^\d+\.\d+\.\d+\.\d+$/u.test(host) || host.includes(':')
  if (isIpLiteral && (isIpv4Private || isIpv6Private)) {
    throw new Error(`openapi: refusing private-network target ${JSON.stringify(url.hostname)}`)
  }
}

/**
 * Render one argument as a scalar path or header segment.
 * @param value - argument value of any JSON shape.
 * @returns the primitive text, or the JSON form for structured values.
 */
function scalarText(value: unknown): string {
  if (typeof value === 'object' && value !== null) return JSON.stringify(value)
  return String(value)
}

/**
 * Append one query value, repeating the key for array values.
 * @param search - target query string.
 * @param name - parameter name.
 * @param value - argument value.
 */
function appendQuery(search: URLSearchParams, name: string, value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) appendQuery(search, name, item)
    return
  }
  search.append(name, isRecord(value) ? JSON.stringify(value) : String(value))
}

/**
 * Apply one security scheme's credential to the planned request.
 * @param schemeName - declared scheme key.
 * @param scheme - scheme declaration, when the document declares it.
 * @param credential - caller-supplied credential.
 * @param headers - mutable header map.
 * @param search - mutable query string.
 */
function applySecurity(
  schemeName: string,
  scheme: OpenApiSecurityScheme | undefined,
  credential: OpenApiCredential,
  headers: Record<string, string>,
  search: URLSearchParams,
): void {
  if (scheme?.type === 'http' && scheme.scheme?.toLowerCase() === 'basic') {
    if (credential.type !== 'basic') throw new Error(`openapi: security ${schemeName} requires basic credentials`)
    headers['authorization'] = `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString('base64')}`
    return
  }
  if (scheme?.type === 'http' || scheme?.type === 'oauth2' || scheme?.type === 'openIdConnect') {
    if (credential.type !== 'bearer') throw new Error(`openapi: security ${schemeName} requires a bearer credential`)
    headers['authorization'] = `Bearer ${credential.value}`
    return
  }
  if (scheme?.type === 'apiKey') {
    if (credential.type !== 'apiKey') throw new Error(`openapi: security ${schemeName} requires an apiKey credential`)
    if (scheme.in === 'query') search.set(scheme.name ?? schemeName, credential.value)
    else if (scheme.in === 'cookie') headers['cookie'] = `${scheme.name ?? schemeName}=${credential.value}`
    else headers[(scheme.name ?? schemeName).toLowerCase()] = credential.value
    return
  }
  throw new Error(`openapi: security scheme ${JSON.stringify(schemeName)} is not declared or not supported`)
}

/**
 * Build one request plan for an operation.
 * @param document - parsed document.
 * @param entry - listed operation.
 * @param args - already validated tool arguments.
 * @param options - base URL, timeout, credentials, and target policy.
 * @returns the planned request; nothing is sent here.
 */
export function buildOpenApiRequest(
  document: OpenApiDocument,
  entry: OpenApiOperationEntry,
  args: Readonly<Record<string, unknown>>,
  options: OpenApiRequestOptions = {},
): OpenApiRequestPlan {
  const base = openApiBaseUrl(document, options.baseUrl)
  let path = entry.path
  const search = new URLSearchParams()
  const headers: Record<string, string> = { accept: 'application/json' }
  for (const parameter of entry.operation.parameters ?? []) {
    const name = parameter.name
    if (name === undefined) continue
    const value = args[name]
    if (value === undefined) {
      if (parameter.in === 'path') throw new Error(`openapi: missing required path parameter ${JSON.stringify(name)}`)
      continue
    }
    if (parameter.in === 'path') path = path.replaceAll(`{${name}}`, encodeURIComponent(scalarText(value)))
    else if (parameter.in === 'query') appendQuery(search, name, value)
    else if (parameter.in === 'header') headers[name.toLowerCase()] = scalarText(value)
  }
  const security = entry.operation.security ?? document.security ?? []
  if (security.length > 0) {
    const satisfied = security.find(requirement =>
      Object.keys(requirement).every(schemeName => options.credentials?.[schemeName] !== undefined))
    if (satisfied === undefined) {
      throw new Error(`openapi: no credential for any security requirement: ${JSON.stringify(security.map(requirement => Object.keys(requirement)))}`)
    }
    for (const schemeName of Object.keys(satisfied)) {
      const credential = options.credentials?.[schemeName]
      if (credential === undefined) continue
      applySecurity(schemeName, document.components?.securitySchemes?.[schemeName], credential, headers, search)
    }
  }
  const bodyValue = args.body
  if (bodyValue !== undefined) headers['content-type'] = 'application/json'
  const query = search.toString()
  const url = new URL(`${base}${path}${query === '' ? '' : `?${query}`}`)
  assertAllowedTarget(url, options.allowPrivateHosts ?? false)
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  return {
    method: entry.method.toUpperCase(),
    url: url.toString(),
    headers,
    ...(bodyValue === undefined ? {} : { body: JSON.stringify(bodyValue) }),
    timeoutMs,
  }
}

/** One shaped response of an executed request. */
export interface OpenApiResponseValue {
  readonly status: number
  readonly schema: OpenApiSchema | undefined
  readonly value: unknown
}

/**
 * Shape a response against the operation's declared response schema.
 * @param entry - listed operation.
 * @param status - HTTP status code.
 * @param text - response body text.
 * @returns the status, the declared JSON schema when one matches, and the parsed value (JSON when declared, else the raw text).
 */
export function readOpenApiResponse(
  entry: OpenApiOperationEntry,
  status: number,
  text: string,
): OpenApiResponseValue {
  const responses = entry.operation.responses ?? {}
  const declared = responses[String(status)] ?? responses.default
  const schema = declared?.content?.['application/json']?.schema
  if (declared?.content?.['application/json'] === undefined) return { status, schema, value: text }
  try {
    return { status, schema, value: JSON.parse(text) }
  } catch {
    return { status, schema, value: text }
  }
}
