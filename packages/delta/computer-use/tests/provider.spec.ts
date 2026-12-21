import { describe, expect, it, vi } from 'vitest'
import type { ComputerProviderOptions } from '../src/index.ts'
import { createComputerProvider, validateComputerAction } from '../src/index.ts'

const SCREEN_ID = '123e4567-e89b-12d3-a456-426614174000'

/** Smallest buffer with the JPEG magic the provider verifies. */
const JPEG = Buffer.from([0xff, 0xd8, 0x00, 0x01])

function nativeScreenshot() {
  return {
    status: 'success',
    image: JPEG.toString('base64'),
    screen: { imageWidth: 100, imageHeight: 50, width: 200, height: 100, scale: 0.5 },
  }
}

function providerWith(runNative: (input: object, signal: AbortSignal) => Promise<object>, approvalOutcome = 'allowed-once') {
  const saveImage = vi.fn(async (_input: { data: Uint8Array; mediaType: 'image/jpeg'; name: string }) => ({
    attachmentId: 'a1', mediaType: 'image/jpeg' as const, bytes: 4, width: 100, height: 50,
  }))
  const request = vi.fn(async (_request: object): Promise<string> => approvalOutcome)
  const provider = createComputerProvider({
    attachments: { saveImage },
    approval: { request },
    runNative,
  })
  return { provider, saveImage, request }
}

const exec = { agent: { session: { id: 'session-1' } }, signal: new AbortController().signal }

describe('validateComputerAction', () => {
  it('accepts observation actions without further fields and freezes the result', () => {
    expect(validateComputerAction({ action: 'screenshot' })).toEqual({ action: 'screenshot' })
    expect(validateComputerAction({ action: 'list_windows' })).toEqual({ action: 'list_windows' })
    expect(Object.isFrozen(validateComputerAction({ action: 'screenshot' }))).toBe(true)
    expect(() => validateComputerAction({ action: 'launch' })).toThrow(/Invalid desktop action/)
  })

  it('requires a screen id and bounded coordinates for input actions', () => {
    expect(() => validateComputerAction({ action: 'click', x: 1, y: 1 })).toThrow(/screenId/)
    expect(validateComputerAction({ action: 'click', screenId: SCREEN_ID, x: 10, y: 20 }))
      .toEqual({ action: 'click', screenId: SCREEN_ID, x: 10, y: 20, button: 'left', count: 1 })
    expect(() => validateComputerAction({ action: 'click', screenId: SCREEN_ID, x: -1, y: 0 })).toThrow(/coordinates/)
    expect(() => validateComputerAction({ action: 'click', screenId: SCREEN_ID, x: 0, y: 0, count: 3 })).toThrow(/Invalid desktop click/)
  })

  it('bounds typed text to printable characters', () => {
    expect(validateComputerAction({ action: 'type', screenId: SCREEN_ID, text: '你好 hello' })).toMatchObject({ text: '你好 hello' })
    expect(() => validateComputerAction({ action: 'type', screenId: SCREEN_ID, text: '' })).toThrow(/printable/)
    expect(() => validateComputerAction({ action: 'type', screenId: SCREEN_ID, text: 'a\u0007b' })).toThrow(/printable/)
  })

  it('validates key names, modifiers, and duplicates', () => {
    expect(validateComputerAction({ action: 'press', screenId: SCREEN_ID, key: 'ctrl+a' })).toMatchObject({ key: 'CTRL+A' })
    expect(validateComputerAction({ action: 'press', screenId: SCREEN_ID, key: 'f12' })).toMatchObject({ key: 'F12' })
    expect(() => validateComputerAction({ action: 'press', screenId: SCREEN_ID, key: 'hyper+a' })).toThrow(/Unsupported desktop key/)
    expect(() => validateComputerAction({ action: 'press', screenId: SCREEN_ID, key: 'ctrl+ctrl+a' })).toThrow(/Duplicate/)
  })

  it('requires a nonzero multiple-of-120 scroll delta', () => {
    expect(validateComputerAction({ action: 'scroll', screenId: SCREEN_ID, x: 0, y: 0, delta: 240 })).toMatchObject({ delta: 240 })
    expect(() => validateComputerAction({ action: 'scroll', screenId: SCREEN_ID, x: 0, y: 0, delta: 0 })).toThrow(/Scroll delta/)
    expect(() => validateComputerAction({ action: 'scroll', screenId: SCREEN_ID, x: 0, y: 0, delta: 130 })).toThrow(/Scroll delta/)
  })
})

describe('createComputerProvider', () => {
  it('requires attachment and approval services', () => {
    expect(() => createComputerProvider({} as ComputerProviderOptions)).toThrow(/attachment and approval/)
  })

  it('returns a denial without touching the desktop', async () => {
    const runNative = vi.fn()
    const { provider } = providerWith(runNative, 'denied')
    await expect(provider.execute({ action: 'screenshot' }, exec)).resolves.toMatchObject({ status: 'denied' })
    expect(runNative).not.toHaveBeenCalled()
  })

  it('captures once, maps later input through the screenshot scale, and then expires the snapshot', async () => {
    const runNative = vi.fn(async () => nativeScreenshot())
    const { provider, saveImage, request } = providerWith(runNative)
    const captured = await provider.execute({ action: 'screenshot' }, exec)
    expect(captured).toMatchObject({ status: 'success', width: 100, height: 50, image: { attachmentId: 'a1' } })
    expect(saveImage).toHaveBeenCalledExactlyOnceWith({ data: JPEG, mediaType: 'image/jpeg', name: 'delta-desktop.jpg' })
    const screenId = captured.screenId

    await expect(provider.execute({ action: 'click', screenId, x: 11, y: 7 }, exec)).resolves.toMatchObject({ status: 'success' })
    expect(runNative).toHaveBeenLastCalledWith({ action: 'click', x: 22, y: 14, button: 'left', count: 1 }, expect.anything())
    expect(request).toHaveBeenCalledTimes(2)

    await expect(provider.execute({ action: 'click', screenId, x: 1, y: 1 }, exec))
      .resolves.toMatchObject({ status: 'error', text: expect.stringMatching(/stale/) as string })
  })

  it('rejects coordinates outside the captured image', async () => {
    const runNative = vi.fn(async () => nativeScreenshot())
    const { provider } = providerWith(runNative)
    const captured = await provider.execute({ action: 'screenshot' }, exec)
    await expect(provider.execute({ action: 'click', screenId: captured.screenId, x: 500, y: 10 }, exec))
      .resolves.toMatchObject({ status: 'error', text: expect.stringMatching(/outside the latest screenshot/) as string })
    expect(runNative).toHaveBeenCalledTimes(1)
  })

  it('refuses work after disposal', async () => {
    const { provider } = providerWith(vi.fn(async () => nativeScreenshot()))
    await provider.dispose()
    await expect(provider.execute({ action: 'screenshot' }, exec)).rejects.toThrow(/shutting down/)
  })
})
