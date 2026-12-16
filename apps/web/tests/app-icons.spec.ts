import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import {
  APP_ICON_VARIANTS, BRAND_SOURCE, ICON_OUTPUT_DIRECTORY, MASKABLE_ARTWORK_SCALE, MASKABLE_SAFE_RADIUS_RATIO,
  renderAppIcons,
} from '../scripts/render-app-icons.ts'

const BRAND_DIRECTORY = fileURLToPath(new URL('../../../packages/client/ui-theme/generated/brand/', import.meta.url))
const REQUIRED_ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256, 512] as const
const PRIMARY_RGB = [36, 88, 204] as const
const DARK_ACCENT_RGB = [125, 166, 245] as const
const WHITE_RGB = [255, 255, 255] as const

async function pixelCounts(path: string): Promise<{
  width: number
  height: number
  transparent: number
  partial: number
  opaque: number
  primary: number
  darkAccent: number
  white: number
  legacyTeal: number
  cornerAlpha: number
}> {
  const { data, info } = await sharp(await readFile(path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let transparent = 0
  let partial = 0
  let opaque = 0
  let primary = 0
  let darkAccent = 0
  let white = 0
  let legacyTeal = 0
  for (let offset = 0; offset < data.length; offset += 4) {
    const r = data[offset]!
    const g = data[offset + 1]!
    const b = data[offset + 2]!
    const a = data[offset + 3]!
    if (a === 0) transparent += 1
    else if (a === 255) opaque += 1
    else partial += 1
    if (a === 255 && r === PRIMARY_RGB[0] && g === PRIMARY_RGB[1] && b === PRIMARY_RGB[2]) primary += 1
    if (a === 255 && r === DARK_ACCENT_RGB[0] && g === DARK_ACCENT_RGB[1] && b === DARK_ACCENT_RGB[2]) darkAccent += 1
    if (a === 255 && r === WHITE_RGB[0] && g === WHITE_RGB[1] && b === WHITE_RGB[2]) white += 1
    if ((r === 40 && g === 111 && b === 120) || (r === 96 && g === 180 && b === 191)) legacyTeal += 1
  }
  return {
    width: info.width, height: info.height, transparent, partial, opaque,
    primary, darkAccent, white, legacyTeal, cornerAlpha: data[3]!,
  }
}

describe('Delta install icons', () => {
  it('renders the committed icon variants from Delta brand artwork', async () => {
    const source = await readFile(BRAND_SOURCE)
    const generated = await renderAppIcons(source)
    expect(generated.map(({ variant }) => variant.file)).toEqual(APP_ICON_VARIANTS.map(variant => variant.file))

    for (const { variant, png } of generated) {
      const actual = await sharp(png).metadata()
      const committed = await sharp(await readFile(join(ICON_OUTPUT_DIRECTORY, variant.file))).metadata()
      expect([actual.width, actual.height]).toEqual([variant.size, variant.size])
      expect([committed.width, committed.height]).toEqual([variant.size, variant.size])
    }
  })

  it('keeps the rounded variants transparent and system-mask variants opaque', async () => {
    for (const variant of APP_ICON_VARIANTS) {
      const { data, info } = await sharp(await readFile(join(ICON_OUTPUT_DIRECTORY, variant.file)))
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      const alpha = (x: number, y: number): number => data[(y * info.width + x) * info.channels + 3]!
      if (variant.kind === 'rounded') {
        expect(alpha(0, 0)).toBe(0)
        expect(alpha(Math.floor(info.width / 2), Math.floor(info.height / 2))).toBe(255)
      } else {
        expect(alpha(0, 0)).toBe(255)
        expect(alpha(Math.floor(info.width / 2), Math.floor(info.height / 2))).toBe(255)
      }
    }
  })

  it('keeps the maskable Delta mark inside the platform safe area', async () => {
    const variant = APP_ICON_VARIANTS.find(entry => entry.kind === 'maskable')!
    const { data, info } = await sharp(await readFile(join(ICON_OUTPUT_DIRECTORY, variant.file)))
      .removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let radius = 0
    for (let y = 0; y < info.height; y += 1) {
      for (let x = 0; x < info.width; x += 1) {
        const offset = (y * info.width + x) * info.channels
        if (data[offset]! < 230 || data[offset + 1]! < 230 || data[offset + 2]! < 230) continue
        radius = Math.max(radius, Math.hypot(x - (info.width - 1) / 2, y - (info.height - 1) / 2))
      }
    }
    expect(MASKABLE_ARTWORK_SCALE).toBeLessThan(1)
    expect(radius).toBeLessThanOrEqual(variant.size * MASKABLE_SAFE_RADIUS_RATIO)
  })

  it('preserves the source logo geometry and alpha while using the blue brand palette', async () => {
    const counts = await pixelCounts(BRAND_SOURCE)
    expect([counts.width, counts.height]).toEqual([512, 512])
    expect({ transparent: counts.transparent, partial: counts.partial, opaque: counts.opaque })
      .toEqual({ transparent: 2100, partial: 368, opaque: 259676 })
    expect(counts.primary).toBeGreaterThan(200000)
    expect(counts.white).toBeGreaterThan(48000)
    expect(counts.legacyTeal).toBe(0)
    expect(counts.cornerAlpha).toBe(0)
  })

  it('keeps the original Delta mark silhouette alpha geometry for brand recoloring', async () => {
    const { data, info } = await sharp(await readFile(BRAND_SOURCE)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const alpha = Buffer.alloc(info.width * info.height)
    for (let index = 0; index < alpha.length; index += 1) alpha[index] = data[index * 4 + 3]!
    expect(createHash('sha256').update(alpha).digest('hex'))
      .toBe('b4965703ec460c2e03f0abcb2c8e83b5765c9678bc49d4b6b78f09a682a0b0aa')
  })

  it('ships standard, monochrome, light, dark, and inverted mark variants with real alpha', async () => {
    const expected: Readonly<Record<string, Partial<Record<'primary' | 'darkAccent' | 'white', number>>>> = {
      'delta-logo.png': { primary: 208074, white: 49214 },
      'delta-mark.png': { white: 49214 },
      'delta-logo-light.png': { primary: 49214 },
      'delta-logo-dark.png': { darkAccent: 49214 },
      'delta-logo-inverted.png': { primary: 49214, white: 208074 },
    }
    for (const [file, colors] of Object.entries(expected)) {
      const counts = await pixelCounts(join(BRAND_DIRECTORY, file))
      expect([counts.width, counts.height]).toEqual([512, 512])
      expect(counts.legacyTeal).toBe(0)
      for (const [color, count] of Object.entries(colors)) {
        expect(counts[color as 'primary' | 'darkAccent' | 'white'], `${file}:${color}`).toBe(count)
      }
    }
    expect((await pixelCounts(join(BRAND_DIRECTORY, 'delta-mark.png'))).transparent).toBe(210542)
    expect((await pixelCounts(join(BRAND_DIRECTORY, 'delta-logo-inverted.png'))).cornerAlpha).toBe(0)
  })

  it('provides a crisp blue-and-white icon at every required rendering size', async () => {
    for (const size of REQUIRED_ICON_SIZES) {
      const path = join(BRAND_DIRECTORY, 'sizes', `delta-logo-${size}.png`)
      const counts = await pixelCounts(path)
      expect([counts.width, counts.height], String(size)).toEqual([size, size])
      expect(counts.legacyTeal, String(size)).toBe(0)
      expect(counts.primary, String(size)).toBeGreaterThan(0)
      expect(counts.white, String(size)).toBeGreaterThan(0)
      expect(counts.cornerAlpha, String(size)).toBeLessThan(255)
    }
  })
})
