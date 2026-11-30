import { createHmac } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { credentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { SessionAuthenticator } from '../src/authenticator.ts'

function base32Decode(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bytes: number[] = []
  let bits = 0
  let buffer = 0
  for (const character of value) {
    buffer = (buffer << 5) | alphabet.indexOf(character)
    bits += 5
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

function totp(secret: string, now: number): string {
  const counter = Math.floor(now / 30_000)
  const counterBytes = Buffer.alloc(8)
  counterBytes.writeBigUInt64BE(BigInt(counter))
  const digest = createHmac('sha1', base32Decode(secret)).update(counterBytes).digest()
  const offset = digest[digest.length - 1]! & 0x0f
  const binary = ((digest[offset]! & 0x7f) << 24)
    | ((digest[offset + 1]! & 0xff) << 16)
    | ((digest[offset + 2]! & 0xff) << 8)
    | (digest[offset + 3]! & 0xff)
  return String(binary % 1_000_000).padStart(6, '0')
}

function authenticator(): {
  readonly ctx: Context
  readonly instance: SessionAuthenticator
  readonly records: Map<CredentialKey, CredentialRecord>
} {
  const ctx = new Context()
  const records = new Map<CredentialKey, CredentialRecord>()
  ctx.provide('credentials', {
    readRecord: (key: CredentialKey) => Promise.resolve(records.get(key)),
    modifyRecord: async (
      key: CredentialKey,
      mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    ) => {
      const current = records.get(key)
      const next = await mutate(current)
      if (next !== undefined) records.set(key, next)
      return next ?? current
    },
  } as never)
  return { ctx, instance: new SessionAuthenticator(ctx), records }
}

describe('Session authenticator', () => {
  it('enrolls a QR-compatible TOTP and rejects invalid and reused codes', async () => {
    vi.useFakeTimers()
    const now = new Date('2026-12-01T00:00:00Z')
    vi.setSystemTime(now)
    try {
      const { instance, records } = authenticator()
      await expect(instance.verify('123456')).rejects.toThrow('Authenticator is not configured')
      const setup = await instance.beginEnrollment()
      const uri = new URL(setup.uri)
      const secret = uri.searchParams.get('secret')

      expect(uri.protocol).toBe('otpauth:')
      expect(uri.hostname).toBe('totp')
      expect(uri.pathname).toBe('/Delta')
      expect(Object.fromEntries(uri.searchParams)).toEqual({
        secret,
        issuer: 'Delta',
        algorithm: 'SHA1',
        digits: '6',
        period: '30',
      })
      expect(secret).toMatch(/^[A-Z2-7]{32}$/)
      await expect(instance.confirmEnrollment('000000')).rejects.toThrow('Authenticator code is invalid')
      await expect(instance.confirmEnrollment('123')).rejects.toThrow('Authenticator code is invalid')
      await expect(instance.isConfigured()).resolves.toBe(false)

      const enrollmentCode = totp(secret!, now.valueOf())
      await instance.confirmEnrollment(enrollmentCode)
      await expect(instance.isConfigured()).resolves.toBe(true)
      await expect(instance.verify(enrollmentCode)).rejects.toThrow('already used')

      const nextTime = now.valueOf() + 30_000
      vi.setSystemTime(nextTime)
      const nextCode = totp(secret!, nextTime)
      await instance.verify(nextCode)
      await expect(instance.verify(nextCode)).rejects.toThrow('already used')
      await expect(instance.verify('123')).rejects.toThrow('invalid or already used')
      await expect(instance.beginEnrollment()).rejects.toThrow('already configured')
      expect([...records.values()]).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('expires an incomplete enrollment', async () => {
    vi.useFakeTimers()
    const now = new Date('2026-12-01T00:00:00Z')
    vi.setSystemTime(now)
    try {
      const { instance } = authenticator()
      const setup = await instance.beginEnrollment()
      const secret = new URL(setup.uri).searchParams.get('secret')
      vi.setSystemTime(now.valueOf() + 5 * 60_000)
      await expect(instance.confirmEnrollment(totp(secret!, Date.now())))
        .rejects.toThrow('Authenticator enrollment expired')
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects malformed credential records and malformed authenticator seeds', async () => {
    const { instance, records } = authenticator()
    const key = credentialKey('dsh-api-session-controller', 'session-lock-totp')
    for (const record of [
      { kind: 'secret', payload: {} },
      { kind: 'grant', payload: undefined },
      { kind: 'grant', payload: null },
      { kind: 'grant', payload: {} },
      { kind: 'grant', payload: { version: 1, secret: 4, lastCounter: 0 } },
      { kind: 'grant', payload: { version: 1, secret: 'SECRET', lastCounter: Number.POSITIVE_INFINITY } },
    ]) {
      records.set(key, record as CredentialRecord)
      await expect(instance.isConfigured()).resolves.toBe(false)
    }

    records.set(key, { kind: 'grant', payload: { version: 1, secret: '!', lastCounter: -1 } } as CredentialRecord)
    await expect(instance.verify('123456')).rejects.toThrow('Authenticator secret is invalid')
  })

  it('rejects a second enrollment that raced with another authenticator write', async () => {
    vi.useFakeTimers()
    const now = new Date(0)
    vi.setSystemTime(now)
    try {
      const { instance, records } = authenticator()
      const setup = await instance.beginEnrollment()
      const secret = new URL(setup.uri).searchParams.get('secret')!
      const enrollmentCode = totp(secret, now.valueOf())
      records.set(credentialKey('dsh-api-session-controller', 'session-lock-totp'), {
        kind: 'grant',
        payload: { version: 1, secret, lastCounter: 0 },
      })
      await expect(instance.confirmEnrollment(enrollmentCode)).rejects.toThrow('already configured')
      expect(await instance.isConfigured()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
