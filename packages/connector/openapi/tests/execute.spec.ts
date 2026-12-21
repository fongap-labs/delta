import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listOpenApiOperations, parseOpenApiDocument } from '../src/document.ts'
import { executeOpenApiOperation } from '../src/execute.ts'

const document = parseOpenApiDocument({
  openapi: '3.0.3',
  info: { title: 'Fixture' },
  paths: {
    '/echo': {
      post: {
        requestBody: { content: { 'application/json': { schema: { type: 'object' } } } },
        responses: {
          200: { content: { 'application/json': { schema: { type: 'object' } } } },
          302: { description: 'redirect' },
        },
      },
    },
    '/redirect': {
      get: { responses: { 302: { description: 'redirect' } } },
    },
  },
})
const [echoEntry, redirectEntry] = listOpenApiOperations(document)
let server: Server
let baseUrl = ''

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url?.startsWith('/redirect') === true) {
      response.writeHead(302, { location: 'http://169.254.169.254/latest' })
      response.end()
      return
    }
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      const parsed: unknown = body === '' ? null : JSON.parse(body)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ body: parsed, method: request.method }))
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => { await new Promise<void>((resolve) => { server.close(() => { resolve() }) }) })

describe('executeOpenApiOperation', () => {
  it('sends the planned request and shapes the JSON response', async () => {
    const result = await executeOpenApiOperation(document, echoEntry!, { body: { hello: 'world' } },
      { baseUrl, allowPrivateHosts: true })
    expect(result.ok).toBe(true)
    expect(result.status).toBe(200)
    expect(result.value).toMatchObject({ method: 'POST', body: { hello: 'world' } })
  })

  it('refuses a private target before sending', async () => {
    await expect(executeOpenApiOperation(document, echoEntry!, {}, { baseUrl })).rejects.toThrow(/refusing/)
  })

  it('does not follow redirects', async () => {
    const result = await executeOpenApiOperation(document, redirectEntry!, {}, { baseUrl, allowPrivateHosts: true })
    expect(result.status).toBe(302)
    expect(result.ok).toBe(false)
  })
})
