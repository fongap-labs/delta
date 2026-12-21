/** Local TOTP enrollment and verification for locked Sessions. */

import { createHmac, randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'

const RECORD_KEY = credentialKey('dsh-api-session-controller', 'session-lock-totp')
const STEP_SECONDS = 30
const CODE_DIGITS = 6
const ENROLLMENT_TTL_MS = 5 * 60_000

interface AuthenticatorRecord {
  readonly version: 1
  readonly secret: string
  readonly lastCounter: number
}

interface PendingEnrollment {
  readonly secret: string
  readonly expiresAt: number
}

/** Owns the authenticator seed in Delta's local credential store. */
export class SessionAuthenticator {
  private enrollment: PendingEnrollment | undefined

  /** @param ctx - Host context with the local credential service. */
  constructor(private readonly ctx: Context) {}

  /** Return whether the local authenticator has been enrolled.
   * @returns whether a valid authenticator seed is stored locally.
   */
  async isConfigured(): Promise<boolean> {
    return parseRecord(await this.ctx.credentials.readRecord(RECORD_KEY)) !== undefined
  }

  /** Begin a short-lived TOTP enrollment and return the URI for a QR renderer.
   * @returns the enrollment URI for a QR renderer.
   */
  async beginEnrollment(): Promise<{ readonly uri: string }> {
    if (await this.isConfigured()) throw new Error('An authenticator is already configured')
    const secret = encodeBase32(randomBytes(20))
    this.enrollment = { secret, expiresAt: Date.now() + ENROLLMENT_TTL_MS }
    const label = encodeURIComponent('Delta')
    const issuer = encodeURIComponent('Delta')
    const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=${CODE_DIGITS}&period=${STEP_SECONDS}`
    return { uri }
  }

  /** Verify the first authenticator code and persist its seed in the local credential store.
   * @param code - current six-digit code from the authenticator app.
   */
  async confirmEnrollment(code: string): Promise<void> {
    const enrollment = this.enrollment
    if (enrollment === undefined || enrollment.expiresAt <= Date.now()) {
      this.enrollment = undefined
      throw new Error('Authenticator enrollment expired')
    }
    const counter = matchingCounter(enrollment.secret, code)
    if (counter === undefined) throw new Error('Authenticator code is invalid')
    await this.ctx.credentials.modifyRecord(RECORD_KEY, (current) => {
      if (current !== undefined) throw new Error('An authenticator is already configured')
      return Promise.resolve({
        kind: 'grant',
        payload: { version: 1, secret: enrollment.secret, lastCounter: counter } satisfies AuthenticatorRecord,
      })
    })
    this.enrollment = undefined
  }

  /** Verify a fresh code and persist its accepted counter to prevent replay.
   * @param code - current six-digit code from the authenticator app.
   */
  async verify(code: string): Promise<void> {
    await this.ctx.credentials.modifyRecord(RECORD_KEY, (current) => {
      const stored = parseRecord(current)
      if (stored === undefined) throw new Error('Authenticator is not configured')
      const counter = matchingCounter(stored.secret, code)
      if (counter === undefined || counter <= stored.lastCounter) throw new Error('Authenticator code is invalid or already used')
      return Promise.resolve({
        kind: 'grant',
        payload: { ...stored, lastCounter: counter } satisfies AuthenticatorRecord,
      })
    })
  }
}

function parseRecord(record: CredentialRecord | undefined): AuthenticatorRecord | undefined {
  if (record?.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null) return undefined
  const value = record.payload as Record<string, unknown>
  if (value.version !== 1 || typeof value.secret !== 'string' || !Number.isSafeInteger(value.lastCounter)) return undefined
  return { version: 1, secret: value.secret, lastCounter: value.lastCounter as number }
}

function matchingCounter(secret: string, code: string): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined
  const current = Math.floor(Date.now() / (STEP_SECONDS * 1000))
  for (const counter of [current - 1, current, current + 1]) {
    if (counter >= 0 && totp(secret, counter) === code) return counter
  }
  return undefined
}

function totp(secret: string, counter: number): string {
  const digest = createHmac('sha1', decodeBase32(secret)).update(counterBuffer(counter)).digest()
  const offset = digest.readUInt8(digest.length - 1) & 0x0f
  const binary = digest.readUInt32BE(offset) & 0x7fffffff
  return String(binary % 10 ** CODE_DIGITS).padStart(CODE_DIGITS, '0')
}

function counterBuffer(counter: number): Buffer {
  const value = Buffer.alloc(8)
  value.writeBigUInt64BE(BigInt(counter))
  return value
}

function encodeBase32(value: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let output = ''
  let bits = 0
  let buffer = 0
  for (const byte of value) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += alphabet.charAt((buffer >>> (bits - 5)) & 31)
      bits -= 5
    }
  }
  return output
}

function decodeBase32(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bytes: number[] = []
  let bits = 0
  let buffer = 0
  for (const character of value) {
    const index = alphabet.indexOf(character)
    if (index < 0) throw new Error('Authenticator secret is invalid')
    buffer = (buffer << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}
