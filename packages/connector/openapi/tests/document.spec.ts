import { describe, expect, it } from 'vitest'
import { listOpenApiOperations, parseOpenApiDocument, resolveLocalRef } from '../src/document.ts'

const minimal = {
  openapi: '3.0.3',
  info: { title: 'Fixture API' },
  paths: {
    '/items': {
      get: { operationId: 'listItems' },
      post: { operationId: 'createItem' },
    },
    '/items/{id}': {
      delete: { operationId: 'deleteItem', deprecated: true },
      patch: { summary: 'update an item' },
    },
  },
}

describe('parseOpenApiDocument', () => {
  it('accepts 3.0.x and 3.1.x documents', () => {
    expect(parseOpenApiDocument(minimal).info.title).toBe('Fixture API')
    expect(parseOpenApiDocument({ ...minimal, openapi: '3.1.0' }).openapi).toBe('3.1.0')
  })

  it('rejects values that are not a supported OpenAPI document', () => {
    expect(() => parseOpenApiDocument([])).toThrow(/must be an object/)
    expect(() => parseOpenApiDocument({ ...minimal, openapi: '2.0' })).toThrow(/unsupported version/)
    expect(() => parseOpenApiDocument({ ...minimal, openapi: '4.0.0' })).toThrow(/unsupported version/)
    expect(() => parseOpenApiDocument({ ...minimal, openapi: undefined })).toThrow(/unsupported version/)
    expect(() => parseOpenApiDocument({ ...minimal, info: {} })).toThrow(/info\.title/)
    expect(() => parseOpenApiDocument({ openapi: '3.0.3', info: { title: 'x' } })).toThrow(/paths/)
  })
})

describe('listOpenApiOperations', () => {
  it('lists declared operations in path order and skips deprecated ones', () => {
    const entries = listOpenApiOperations(parseOpenApiDocument(minimal))
    expect(entries.map(entry => `${entry.method} ${entry.path}`)).toEqual([
      'get /items',
      'post /items',
      'patch /items/{id}',
    ])
  })
})

describe('resolveLocalRef', () => {
  const document = parseOpenApiDocument({
    ...minimal,
    components: {
      schemas: {
        Item: { type: 'object', properties: { name: { type: 'string' } } },
        ItemList: { $ref: '#/components/schemas/Item' },
        Loop: { $ref: '#/components/schemas/Loop' },
      },
    },
  })

  it('follows local references to the concrete schema', () => {
    expect(resolveLocalRef(document, { $ref: '#/components/schemas/ItemList' })).toMatchObject({ type: 'object' })
  })

  it('rejects remote references and reference cycles', () => {
    expect(() => resolveLocalRef(document, { $ref: 'https://example.invalid/schema.json' })).toThrow(/remote or non-local/)
    expect(() => resolveLocalRef(document, { $ref: '#/components/schemas/Loop' })).toThrow(/cycle/)
    expect(() => resolveLocalRef(document, { $ref: '#/components/schemas/Missing' })).toThrow(/does not resolve/)
  })
})
