import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { packIco, TRAY_ICON_PATHS, TRAY_ICON_SIZES, unpackIco, type IcoEntry } from '../scripts/render-tray-icon.ts'

const APP_ICON_ICO = fileURLToPath(new URL('../resources/delta-brand/delta.ico', import.meta.url))
const APP_ICON_SIZES = [16, 20, 24, 32, 48, 64, 96, 128, 256] as const

/** Smallest valid-looking PNG stream: signature plus an IHDR chunk declaring the given edge. */
function pngStub(width: number, height = width): Buffer {
  const png = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
  png.writeUInt32BE(13, 8)
  png.write('IHDR', 12)
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  return png
}

describe('tray icon packaging', () => {
  it('packs PNG entries into a Vista-style ICO directory and reads them back', () => {
    const entries: IcoEntry[] = [{ size: 16, png: pngStub(16) }, { size: 256, png: pngStub(256) }]
    const ico = packIco(entries)
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBe(2)
    // 256 px is encoded as 0 in the one-byte edge fields.
    expect([ico.readUInt8(6 + 16), ico.readUInt8(6 + 17)]).toEqual([0, 0])
    expect(ico.readUInt32LE(6 + 12)).toBe(6 + 32)
    expect(unpackIco(ico)).toEqual(entries)
  })

  it('rejects bitmaps that disagree with their declared edge, oversized edges, and non-PNG data', () => {
    expect(() => packIco([{ size: 16, png: pngStub(24) }])).toThrow('is 24x24, expected 16')
    expect(() => packIco([{ size: 512, png: pngStub(512) }])).toThrow('unsupported bitmap edge 512')
    expect(() => packIco([{ size: 16, png: Buffer.from('not a png stream, long enough to be read') }])).toThrow('not a PNG stream')
    expect(() => unpackIco(Buffer.from('BM'))).toThrow('not an ICO file')
    const forged = packIco([{ size: 16, png: pngStub(16) }])
    forged.writeUInt8(20, 6)
    expect(() => unpackIco(forged)).toThrow('declares 20 but holds 16x16')
  })

  it('ships one crisp bitmap per supported display scale in the committed tray icon', () => {
    const entries = unpackIco(readFileSync(TRAY_ICON_PATHS.output))
    expect(entries.map(entry => entry.size)).toEqual([...TRAY_ICON_SIZES])
    for (const entry of entries) expect(entry.png.length).toBeGreaterThan(100)
  })

  it('renders blue-and-white Delta glyphs with rounded alpha for every tray and app icon size', async () => {
    for (const [path, sizes] of [[TRAY_ICON_PATHS.output, TRAY_ICON_SIZES], [APP_ICON_ICO, APP_ICON_SIZES]] as const) {
      const entries = unpackIco(readFileSync(path))
      expect(entries.map(entry => entry.size)).toEqual([...sizes])
      for (const entry of entries) {
        const { data, info } = await sharp(entry.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        expect([info.width, info.height]).toEqual([entry.size, entry.size])
        let primary = 0
        let white = 0
        let partialAlpha = 0
        for (let offset = 0; offset < data.length; offset += 4) {
          const [red, green, blue, alpha] = [data[offset]!, data[offset + 1]!, data[offset + 2]!, data[offset + 3]!]
          if (alpha > 0 && alpha < 255) partialAlpha += 1
          if (alpha === 255 && red === 36 && green === 88 && blue === 204) primary += 1
          if (alpha === 255 && red === 255 && green === 255 && blue === 255) white += 1
        }
        expect(primary, `${path}:${String(entry.size)} primary`).toBeGreaterThan(0)
        expect(white, `${path}:${String(entry.size)} white`).toBeGreaterThan(0)
        expect(partialAlpha, `${path}:${String(entry.size)} alpha`).toBeGreaterThan(0)
        expect(data[3], `${path}:${String(entry.size)} corner alpha`).toBeLessThan(255)
      }
    }
  })
})
