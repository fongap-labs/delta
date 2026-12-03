/** User-selected desktop routing and the system proxy answer returned by Electron. */

/** Accept a credential-free HTTP(S) proxy endpoint without a path or query.
 * @param value - URL text entered by the user.
 * @returns whether the value is a supported proxy endpoint.
 */
export function isValidUserProxyUrl(value: string): boolean {
  const url = URL.parse(value.trim())
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:')
    && url.hostname !== '' && url.username === '' && url.password === ''
    && (url.pathname === '/' || url.pathname === '') && url.search === '' && url.hash === ''
}

/** Convert Electron's per-URL proxy directives into a supported proxy URL or direct route.
 * @param result - proxy directives returned by Electron.
 * @returns the first supported proxy URL, or `undefined` for a direct route.
 */
export function parseSystemProxyResult(result: string): string | undefined {
  for (const directive of result.split(';')) {
    const [kind, address, ...extra] = directive.trim().split(/\s+/u)
    if (kind === undefined || kind === '') continue
    if (kind.toUpperCase() === 'DIRECT') return undefined
    if (extra.length !== 0 || address === undefined) continue
    const protocol = kind.toUpperCase() === 'PROXY' ? 'http:'
      : kind.toUpperCase() === 'HTTPS' ? 'https:' : undefined
    if (protocol === undefined) continue
    const proxy = URL.parse(`${protocol}//${address}`)
    if (proxy !== null && proxy.hostname !== '' && proxy.username === '' && proxy.password === '') return proxy.href
  }
  throw new Error('The system proxy did not provide a route that this app can use.')
}
