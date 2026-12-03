import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  installProxyWithResolver,
  isValidUserProxyUrl,
  parseSystemProxyResult,
  proxyRouteForAsync,
} from '../../../packages/util/http-proxy/src/index.ts'

let proxy: Server
let origin: Server
let proxyUrl: string
let originUrl: string
const proxied: string[] = []

function listen(server: Server): Promise<AddressInfo> {
  return new Promise((resolve) => { server.listen(0, '127.0.0.1', () => { resolve(server.address() as AddressInfo) }) })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => { server.close(() => { resolve() }) })
}

beforeAll(async () => {
  proxy = createServer((request, response) => {
    proxied.push(request.url ?? '')
    response.end('SYSTEM_PROXY')
  })
  origin = createServer((_request, response) => { response.end('DIRECT') })
  const [proxyAddress, originAddress] = await Promise.all([listen(proxy), listen(origin)])
  proxyUrl = `http://127.0.0.1:${String(proxyAddress.port)}`
  originUrl = `http://127.0.0.1:${String(originAddress.port)}/probe`
})

afterAll(async () => { await Promise.all([close(proxy), close(origin)]) })

describe('desktop network preference helpers', () => {
  it('accepts only credential-free HTTP(S) proxy origins', () => {
    expect(isValidUserProxyUrl('http://proxy.example:8080')).toBe(true)
    expect(isValidUserProxyUrl('https://proxy.example:8443/')).toBe(true)
    expect(isValidUserProxyUrl('socks5://proxy.example:1080')).toBe(false)
    expect(isValidUserProxyUrl('http://user:secret@proxy-host:8080')).toBe(false)
    expect(isValidUserProxyUrl('http://proxy.example:8080/path')).toBe(false)
  })

  it('reads Electron system directives in order and preserves direct fallbacks', () => {
    expect(parseSystemProxyResult('PROXY proxy.example:8080; DIRECT')).toBe('http://proxy.example:8080/')
    expect(parseSystemProxyResult('HTTPS proxy.example:8443; DIRECT')).toBe('https://proxy.example:8443/')
    expect(parseSystemProxyResult('DIRECT; PROXY proxy.example:8080')).toBeUndefined()
    expect(parseSystemProxyResult('SOCKS5 proxy.example:1080; DIRECT')).toBeUndefined()
    expect(() => parseSystemProxyResult('SOCKS5 proxy.example:1080')).toThrow('The system proxy did not provide a route that this app can use.')
  })

  it('routes fetch through the resolved proxy and keeps loopback direct', async () => {
    const resolved: string[] = []
    const dispose = await installProxyWithResolver(async (url) => {
      resolved.push(url.origin)
      return proxyUrl
    })
    try {
      const route = await proxyRouteForAsync(new URL('http://origin.test/probe'))
      expect(route).toMatchObject({ proxied: true, proxy: proxyUrl })
      expect((await fetch('http://origin.test/probe')).status).toBe(200)
      expect(await (await fetch(originUrl)).text()).toBe('DIRECT')
      expect(proxied).toEqual(['http://origin.test/probe'])
      expect(resolved).toEqual(['http://origin.test', 'http://origin.test'])
    } finally {
      await dispose()
    }
  })

  it('fails requests when the system proxy resolver fails instead of silently connecting directly', async () => {
    const dispose = await installProxyWithResolver(async () => { throw new Error('system resolver failed') })
    try {
      await expect(fetch('http://origin.test/probe')).rejects.toThrow()
    } finally {
      await dispose()
    }
  })
})
