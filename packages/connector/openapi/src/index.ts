/**
 * OpenAPI business API import: parse OpenAPI 3.0/3.1 documents and convert
 * their operations into Agent-callable tool definitions.
 * @module @deepseek-ai/dsh-openapi
 */

export {
  listOpenApiOperations,
  OPENAPI_METHODS,
  parseOpenApiDocument,
  resolveLocalRef,
} from './document.ts'
export type {
  OpenApiDocument,
  OpenApiMethod,
  OpenApiOperation,
  OpenApiOperationEntry,
  OpenApiParameter,
  OpenApiPathItem,
  OpenApiRequestBody,
  OpenApiResponse,
  OpenApiSchema,
  OpenApiSecurityRequirement,
  OpenApiSecurityScheme,
} from './document.ts'
export {
  openApiToolDefinition,
  openApiToolDescription,
  openApiToolName,
  openApiToolParameters,
  schemaToValueSpec,
} from './tool.ts'
export type { OpenApiToolDefinition } from './tool.ts'
export {
  assertAllowedTarget,
  buildOpenApiRequest,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  openApiBaseUrl,
  readOpenApiResponse,
} from './request.ts'
export type {
  OpenApiCredential,
  OpenApiRequestOptions,
  OpenApiRequestPlan,
  OpenApiResponseValue,
} from './request.ts'
export { executeOpenApiOperation } from './execute.ts'
export type { OpenApiExecuteOptions, OpenApiExecutionResult } from './execute.ts'
