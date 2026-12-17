/**
 * Address classification shared by every web egress: whether an IPv4 or IPv6
 * literal is a public unicast destination. Pure and network-free; a caller
 * resolves host names and checks every resolved address.
 *
 * @module @deepseek-ai/dsh-web/address-policy
 */

import { isIP } from 'node:net'

/** Whether a dotted IPv4 address is not a public unicast destination. */
function isPrivateIPv4(address: string): boolean {
  const [a = 0, b = 0] = address.split('.').map(Number)
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // carrier-grade NAT
  if (a === 169 && b === 254) return true // link-local, including cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if ((a === 198 && b === 51) || (a === 203 && b === 0)) return true // documentation
  if (a >= 224) return true // multicast, reserved, broadcast
  return false
}

/** Eight 16-bit hextets of an IPv6 address, or undefined when it does not parse. */
function parseIPv6(address: string): number[] | undefined {
  if (isIP(address) !== 6) return undefined
  const bare = address.split('%')[0] ?? address
  const [head, tail] = bare.split('::')
  const parse = (part: string | undefined): number[] => (part === undefined || part === '')
    ? []
    : part.split(':').flatMap((hextet) => {
      if (!hextet.includes('.')) return [Number.parseInt(hextet, 16)]
      const [a = 0, b = 0, c = 0, d = 0] = hextet.split('.').map(Number)
      return [(a << 8) | b, (c << 8) | d]
    })
  const left = parse(head)
  const right = parse(tail)
  const zeros = 8 - left.length - right.length
  if (tail === undefined ? zeros !== 0 : zeros < 0) return undefined
  return [...left, ...Array.from({ length: zeros }, () => 0), ...right]
}

/** Whether an IPv6 address is not a public unicast destination. */
function isPrivateIPv6(hextets: readonly number[]): boolean {
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = hextets
  const embedded = (): string => `${String(h6 >> 8)}.${String(h6 & 0xff)}.${String(h7 >> 8)}.${String(h7 & 0xff)}`
  // Unspecified and loopback.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 <= 1) return true
  // IPv4-mapped and the deprecated IPv4-compatible forms.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) return isPrivateIPv4(embedded())
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return isPrivateIPv4(embedded())
  // NAT64 and 6to4 carry an IPv4 destination in their low bits.
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return isPrivateIPv4(embedded())
  if (h0 === 0x2002) return isPrivateIPv4(`${String(h1 >> 8)}.${String(h1 & 0xff)}.${String(h2 >> 8)}.${String(h2 & 0xff)}`)
  if ((h0 & 0xfe00) === 0xfc00) return true // unique local
  if ((h0 & 0xffc0) === 0xfe80) return true // link-local
  if ((h0 & 0xff00) === 0xff00) return true // multicast
  if (h0 === 0x2001 && h1 === 0x0db8) return true // documentation
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true // discard-only
  if (h0 === 0x2001 && h1 === 0) return true // Teredo
  return false
}

/**
 * Whether an address is not a public unicast destination: loopback, private,
 * link-local, carrier-grade NAT, multicast, unspecified, reserved, or a cloud
 * metadata endpoint. Only literal IP addresses classify here; a host name is
 * resolved by the caller and each resolved address is checked.
 * @param address - IPv4 or IPv6 literal.
 * @returns true for a destination the default policy refuses.
 */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) return isPrivateIPv4(address)
  const hextets = parseIPv6(address)
  return hextets === undefined ? false : isPrivateIPv6(hextets)
}
