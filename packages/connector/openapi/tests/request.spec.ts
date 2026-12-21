import { describe, expect, it } from 'vitest'
import { listOpenApiOperations, parseOpenApiDocument } from '../src/document.ts'
import { assertAllowedTarget, buildOpenApiRequest, openApiBaseUrl, readOpenApiResponse } from '../src/request.ts'

const document = parseOpenApiDocument({
  openapi: '3.0.3',
  info: { title: 'Fixture' },
  servers: [{ url: 'https://api.example.test/v1/' }],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer' },
      keyAuth: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
      queryKey: { type: 'apiKey', in: 'query', name: 'key' },
    },
  },
  paths: {
    '/items/{id}': {
      get: {
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'expand', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
          { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
        ],
        responses: { 200: { content: { 'application/json': { schema: { type: 'object' } } } }, 404: { description: 'missing' } },
      },
      post: {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'object' } } } },
        security: [{ keyAuth: [] }, { queryKey: [] }],
        responses: { default: { content: { 'application/json': { schema: { type: 'object' } } } } },
      },
    },
  },
})
const [getEntry, postEntry] = listOpenApiOperations(document)

describe('openApiBaseUrl', () => {
  it('prefers the override and trims trailing slashes', () => {
    expect(openApiBaseUrl(document)).toBe('https://api.example.test/v1')
    expect(openApiBaseUrl(document, 'http://internal.test/')).toBe('http://internal.test')
  })

  it('refuses a document without any server URL', () => {
    const bare = parseOpenApiDocument({ openapi: '3.0.3', info: { title: 'x' }, paths: {} })
    expect(() => openApiBaseUrl(bare)).toThrow(/no server URL/)
  })
})

describe('assertAllowedTarget', () => {
  it('accepts public http(s) targets only', () => {
    expect(() => { assertAllowedTarget(new URL('https://api.example.test/items')) }).not.toThrow()
    expect(() => { assertAllowedTarget(new URL('ftp://example.test/x')) }).toThrow(/protocol/)
    const credentialed = new URL('https://example.test/x')
    credentialed.username = 'user'
    credentialed.password = 'pass'
    expect(() => { assertAllowedTarget(credentialed) }).toThrow(/credentials in the URL/)
  })

  it('refuses loopback and private-network literals unless allowed', () => {
    for (const target of ['http://localhost/x', 'http://127.0.0.1/x', 'http://10.1.2.3/x', 'http://192.168.0.1/x', 'http://169.254.169.254/latest', 'http://[::1]/x']) {
      expect(() => { assertAllowedTarget(new URL(target)) }, target).toThrow(/refusing/)
      expect(() => { assertAllowedTarget(new URL(target), true) }, target).not.toThrow()
    }
  })
})

describe('buildOpenApiRequest', () => {
  it('substitutes path, query, and header parameters and attaches the security credential', () => {
    const plan = buildOpenApiRequest(document, getEntry!, {
      id: 'a b', expand: ['x', 'y'], 'X-Trace': 'trace-1',
    }, { credentials: { bearerAuth: { type: 'bearer', value: 'token' } } })
    expect(plan.method).toBe('GET')
    expect(plan.url).toBe('https://api.example.test/v1/items/a%20b?expand=x&expand=y')
    expect(plan.headers).toMatchObject({ accept: 'application/json', 'x-trace': 'trace-1', authorization: 'Bearer token' })
    expect(plan.body).toBeUndefined()
    expect(plan.timeoutMs).toBe(30_000)
  })

  it('serializes the JSON body, applies apiKey schemes, and bounds the timeout', () => {
    const headers = buildOpenApiRequest(document, postEntry!, { id: 'i1', body: { name: 'n' } }, {
      timeoutMs: 1, credentials: { keyAuth: { type: 'apiKey', value: 'k' } },
    })
    expect(headers.method).toBe('POST')
    expect(headers.headers['content-type']).toBe('application/json')
    expect(headers.headers['x-api-key']).toBe('k')
    expect(headers.body).toBe('{"name":"n"}')
    expect(headers.timeoutMs).toBe(1_000)
  })

  it('refuses a missing path parameter, a missing credential, and a private base URL', () => {
    expect(() => buildOpenApiRequest(document, getEntry!, {}, { credentials: { bearerAuth: { type: 'bearer', value: 't' } } }))
      .toThrow(/missing required path parameter/)
    expect(() => buildOpenApiRequest(document, getEntry!, { id: 'x' })).toThrow(/no credential/)
    expect(() => buildOpenApiRequest(document, getEntry!, { id: 'x' }, {
      baseUrl: 'http://127.0.0.1:9', credentials: { bearerAuth: { type: 'bearer', value: 't' } },
    })).toThrow(/refusing/)
  })
})

describe('readOpenApiResponse', () => {
  it('parses JSON when the response declares a JSON media type and keeps text otherwise', () => {
    expect(readOpenApiResponse(getEntry!, 200, '{"a":1}')).toMatchObject({ status: 200, value: { a: 1 } })
    expect(readOpenApiResponse(getEntry!, 404, 'not found')).toMatchObject({ status: 404, value: 'not found' })
    expect(readOpenApiResponse(getEntry!, 200, 'not json')).toMatchObject({ status: 200, value: 'not json' })
    expect(readOpenApiResponse(postEntry!, 500, '{"b":2}')).toMatchObject({ status: 500, value: { b: 2 } })
  })
})
