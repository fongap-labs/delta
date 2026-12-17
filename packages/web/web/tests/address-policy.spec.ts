import { describe, expect, it } from 'vitest'
import { isPrivateAddress } from '../src/address-policy.ts'

describe('isPrivateAddress', () => {
  it('classifies private, local, and reserved addresses apart from public ones', () => {
    for (const address of [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1',
      '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd12::1', '::ffff:127.0.0.1',
      '64:ff9b::7f00:1', '2002:7f00:1::',
    ]) expect(isPrivateAddress(address), address).toBe(true)
    for (const address of [
      '8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8',
    ]) expect(isPrivateAddress(address), address).toBe(false)
    expect(isPrivateAddress('not-an-address')).toBe(false)
  })
})
