import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import {
  APP_ICON_VARIANTS, BRAND_SOURCE, ICON_OUTPUT_DIRECTORY, MASKABLE_ARTWORK_SCALE, MASKABLE_SAFE_RADIUS_RATIO,
  renderAppIcons,
} from '../scripts/render-app-icons.ts'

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
})
