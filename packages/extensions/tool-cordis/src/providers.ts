/** First-party Host inspect providers registered by the Cordis tool package. */

import type { Context } from '@deepseek-ai/cordis'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import { InspectError, type HostCordisInspectProviderRegistration } from '@deepseek-ai/dsh-cordis-host-runner'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { queryLiveConfig } from './config.ts'

const EMPTY_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const
const ANY_OUTPUT = { description: 'JSON data owned by this inspect provider.' } as const
const SERVICE_INPUT = exactInput('service', 'Exact Service key. Omit it for the compact Service and method-signature directory.')
const EVENT_INPUT = exactInput('event', 'Exact Event name. Omit it for the compact Event and listener-signature directory.')
const SERVICE_OUTPUT = {
  description: 'Compact Service directory, or one exact Service contract with only its referenced type declarations.',
} as const
const EVENT_OUTPUT = {
  description: 'Compact Event directory, or one exact Event contract with only its referenced type declarations.',
} as const
const CONFIG_INPUT: JsonValue = {
  type: 'object',
  properties: {
    entry: { type: 'string', description: 'Exact Loader entry id from the directory; returns that entry\'s projected Config schema.' },
    name: { type: 'string', description: 'Exact plugin package name; limits the directory to its entries.' },
    offset: { type: 'number', description: 'Zero-based directory offset; defaults to 0.' },
    limit: { type: 'number', description: 'Directory page size, from 1 to 100; defaults to 25.' },
  },
  additionalProperties: false,
}
const CONFIG_OUTPUT = {
  description: 'One directory page of live entries with patch ids, Config status, total, and nextOffset, or one entry\'s projected JSON Schema with shared definitions, omission acceptance, and projection limitations.',
} as const
const RUNTIME_OUTPUT = {
  description: 'Object whose version field is the exact running Delta version.',
} as const

let apiCatalogPromise: Promise<typeof import('./api-catalog.ts')> | undefined
let hostEvents: readonly import('./api-catalog.ts').EventApiEntry[] | undefined

function loadApiCatalog(): Promise<typeof import('./api-catalog.ts')> {
  if (apiCatalogPromise === undefined) {
    apiCatalogPromise = import('./api-catalog.ts').catch((error: unknown) => {
      apiCatalogPromise = undefined
      throw error
    })
  }
  return apiCatalogPromise
}

/**
 * Construct Host providers over generated Catalogs, evaluator declarations, and live Tool scope.
 * @param ctx - Host context used for live Loader Config and Agent-scoped Tool queries.
 * @returns registrations for catalog and live Host capabilities.
 */
export function hostInspectProviders(ctx: Context): HostCordisInspectProviderRegistration[] {
  return [
    registration(
      'Service',
      'Progressive Host Service discovery: compact capability/signature directory, then one exact coding contract.',
      'listService',
      async (input) => {
        const { queryServiceApi } = await loadApiCatalog()
        return queryServiceApi(readExact(input, 'service')) as unknown as JsonValue
      },
      SERVICE_INPUT,
      SERVICE_OUTPUT,
    ),
    registration(
      'Event',
      'Progressive Host Event discovery: compact listener directory, then one exact event contract.',
      'listEvents',
      async (input) => {
        const { EVENT_API, queryEventApi } = await loadApiCatalog()
        hostEvents ??= EVENT_API.filter(event => !event.name.startsWith('cordis/'))
        return queryEventApi(readExact(input, 'event'), hostEvents) as JsonValue
      },
      EVENT_INPUT,
      EVENT_OUTPUT,
    ),
    registration(
      'Config',
      'Progressive live plugin Config discovery: paged entry directory with schema status, then one entry\'s exact JSON Schema.',
      'listConfigs',
      input => queryLiveConfig(ctx, input),
      CONFIG_INPUT,
      CONFIG_OUTPUT,
    ),
    registration(
      'Runtime',
      'Running Delta runtime version, the version that plugin engines.dsh ranges and DSH peer dependencies are checked against.',
      'getVersion',
      () => ({ version: getDshRuntimeVersion() }),
      undefined,
      RUNTIME_OUTPUT,
    ),
    {
      manifest: {
        id: 'Tool',
        description: 'Tools visible to the requesting Agent, including scoped and dynamic registrations.',
        methods: [{
          name: 'listTools',
          description: 'Return every Tool schema currently callable by this Agent.',
          inputSchema: EMPTY_INPUT,
          outputSchema: ANY_OUTPUT,
        }],
      },
      query(method, _input, context) {
        if (method !== 'listTools') throw new InspectError(`unknown Tool inspect method "${method}"`, 'INSPECT_METHOD_NOT_FOUND')
        return Promise.resolve({ tools: ctx.tools.schemas(context.agent) } as unknown as JsonValue)
      },
    },
  ]
}

function registration(
  id: string,
  description: string,
  method: string,
  query: (input: JsonValue | undefined) => JsonValue | Promise<JsonValue>,
  inputSchema: JsonValue = EMPTY_INPUT,
  outputSchema: JsonValue = ANY_OUTPUT,
): HostCordisInspectProviderRegistration {
  return {
    manifest: {
      id,
      description,
      methods: [{
        name: method,
        description,
        inputSchema,
        outputSchema,
      }],
    },
    async query(requested, input) {
      if (requested !== method) throw new InspectError(`unknown ${id} inspect method "${requested}"`, 'INSPECT_METHOD_NOT_FOUND')
      return await query(input)
    },
  }
}

function exactInput(field: string, description: string): JsonValue {
  return { type: 'object', properties: { [field]: { type: 'string', description } }, additionalProperties: false }
}

function readExact(input: JsonValue | undefined, field: string): string | undefined {
  if (input === undefined || input === null || Array.isArray(input) || typeof input !== 'object') return undefined
  const value = input[field]
  return typeof value === 'string' ? value : undefined
}
