import { describe, expect, it } from 'vitest'
import { listOpenApiOperations, parseOpenApiDocument } from '../src/document.ts'
import { openApiToolDefinition, openApiToolDescription, openApiToolName, openApiToolParameters, schemaToValueSpec } from '../src/tool.ts'

function documentWith(paths: object, components: object = {}) {
  return parseOpenApiDocument({ openapi: '3.0.3', info: { title: 'Fixture' }, paths, components })
}

describe('openApiToolName', () => {
  it('prefers the operationId and falls back to a method-path slug', () => {
    const document = documentWith({
      '/items/{id}': { get: { operationId: 'getItem' } },
      '/items': { post: {} },
    })
    const [byId, byPath] = listOpenApiOperations(document)
    expect(openApiToolName(byId!)).toBe('getItem')
    expect(openApiToolName(byPath!)).toBe('post_items')
  })

  it('sanitizes characters outside the identifier set and bounds the length', () => {
    const document = documentWith({ '/x': { get: { operationId: `find things ${'long-'.repeat(20)}` } } })
    const [entry] = listOpenApiOperations(document)
    const name = openApiToolName(entry!)
    expect(name).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(name.length).toBeLessThanOrEqual(64)
  })
})

describe('openApiToolDescription', () => {
  it('names the method, path, and summary, and bounds the text', () => {
    const document = documentWith({ '/items': { get: { summary: 'List items', description: 'x'.repeat(5000) } } })
    const [entry] = listOpenApiOperations(document)
    const description = openApiToolDescription(entry!)
    expect(description).toContain('List items (GET /items).')
    expect(description.length).toBeLessThanOrEqual(2000)
  })
})

describe('schemaToValueSpec', () => {
  const document = documentWith({})

  it('maps primitives, enums, arrays, and objects', () => {
    expect(schemaToValueSpec(document, { type: 'string' })).toEqual({ type: 'string' })
    expect(schemaToValueSpec(document, { type: 'integer' })).toEqual({ type: 'integer' })
    expect(schemaToValueSpec(document, { type: 'number' })).toEqual({ type: 'number' })
    expect(schemaToValueSpec(document, { type: 'boolean' })).toEqual({ type: 'boolean' })
    expect(schemaToValueSpec(document, { type: 'string', enum: ['a', 'b'] })).toEqual({ type: 'string', enum: ['a', 'b'] })
    expect(schemaToValueSpec(document, { type: 'array', items: { type: 'string' } }))
      .toEqual({ type: 'array', items: { type: 'string' } })
    expect(schemaToValueSpec(document, {
      type: 'object',
      properties: { count: { type: 'integer' }, note: { type: 'string' } },
      required: ['count'],
    })).toEqual({
      type: 'object',
      properties: { count: { type: 'integer', required: true }, note: { type: 'string' } },
      additionalProperties: false,
    })
  })

  it('degrades unsupported constructs to an unconstrained JSON value', () => {
    expect(schemaToValueSpec(document, { type: 'mystery' })).toEqual({ type: 'json' })
    expect(schemaToValueSpec(document, {})).toEqual({ type: 'json' })
  })
})

describe('openApiToolParameters', () => {
  it('marks path parameters required, keeps query parameters optional, and folds a JSON body under body', () => {
    const document = documentWith({
      '/items/{id}': {
        put: {
          parameters: [
            { name: 'id', in: 'path', schema: { type: 'string' } },
            { name: 'expand', in: 'query', schema: { type: 'boolean' } },
          ],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } },
          },
        },
      },
    })
    const [entry] = listOpenApiOperations(document)
    expect(openApiToolParameters(document, entry!)).toEqual({
      id: { type: 'string', required: true },
      expand: { type: 'boolean' },
      body: {
        type: 'object',
        properties: { name: { type: 'string', required: true } },
        additionalProperties: false,
        required: true,
      },
    })
  })
})

describe('openApiToolDefinition', () => {
  it('combines name, description, parameters, and address', () => {
    const document = documentWith({ '/items': { get: { operationId: 'listItems', summary: 'List items' } } })
    const [entry] = listOpenApiOperations(document)
    expect(openApiToolDefinition(document, entry!)).toEqual({
      name: 'listItems',
      description: 'List items (GET /items).',
      parameters: {},
      method: 'get',
      path: '/items',
    })
  })
})
