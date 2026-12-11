import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const require = createRequire(resolve(root, 'apps/desktop/package.json'))
const sharp = require('sharp')
const mode = process.argv[2]
if (mode !== '--generate' && mode !== '--check') throw new Error('Usage: rasterize-brand-assets.mjs <--generate|--check>.')

const sourcePath = resolve(root, 'packages/client/ui-theme/brand/delta-logo-source.png')
const source = await readFile(sourcePath)
const sourceImage = sharp(source).ensureAlpha()
const sourceMeta = await sourceImage.metadata()
if (sourceMeta.width !== 512 || sourceMeta.height !== 512 || sourceMeta.format !== 'png') {
  throw new Error('Delta brand source must be a 512 × 512 PNG.')
}

const logo512 = await sourceImage.png({ compressionLevel: 9 }).toBuffer()
const logo256 = await sharp(logo512).resize(256, 256).png({ compressionLevel: 9 }).toBuffer()
const icon = await sharp(logo512).resize(1024, 1024).png({ compressionLevel: 9 }).toBuffer()
const mark512 = await createMarkMask(logo512)
const mark256 = await sharp(mark512).resize(256, 256).png({ compressionLevel: 9 }).toBuffer()
const logoData = `data:image/png;base64,${logo512.toString('base64')}`
const svg = (withTrayGlyph = false) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${withTrayGlyph ? '<g id="tray-glyph">' : ''}<image href="${logoData}" width="1024" height="1024"/>${withTrayGlyph ? '</g>' : ''}</svg>\n`

const appIcon = svg()
const windowsIcon = svg(true)
const outputs = new Map([
  ['packages/client/ui-theme/generated/brand/delta-logo.png', logo512],
  ['packages/client/ui-theme/generated/brand/delta-mark.png', mark512],
  ['packages/client/ui-brand-official/src/client/assets/delta-logo-256x256.png', logo256],
  ['packages/client/ui-settings-account/src/client/assets/tray-template.png', mark256],
  ['apps/desktop/resources/icon.svg', Buffer.from(appIcon)],
  ['apps/desktop/resources/icon-windows.svg', Buffer.from(windowsIcon)],
  ['apps/desktop/resources/icon-macos.svg', Buffer.from(appIcon)],
  ['apps/desktop/resources/icon.png', icon],
  ['apps/desktop/resources/icon-windows.png', icon],
  ['apps/desktop/resources/icon-macos.png', icon],
  ['apps/desktop/resources/tray-windows.ico', await createIco(icon, [16, 20, 24, 32, 40, 48, 64])],
  ['apps/desktop/resources/delta-brand/delta-logo-256x256.png', logo256],
  ['apps/desktop/resources/delta-brand/delta-logo-512x512.png', logo512],
  ['apps/desktop/resources/delta-brand/tray-template.png', mark256],
  ['apps/desktop/resources/delta-brand/delta.ico', await createIco(logo512, [16, 32, 48, 64, 128, 256])],
])

const stale = []
for (const [relativePath, expected] of outputs) {
  const path = resolve(root, relativePath)
  let existing
  try { existing = await readFile(path) } catch (missingOutput) { void missingOutput /* The generator creates missing outputs. */ }
  if (existing?.equals(expected)) continue
  stale.push(relativePath)
  if (mode === '--generate') {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, expected)
  }
}
if (mode === '--check' && stale.length > 0) {
  throw new Error(`Generated brand assets are stale: ${stale.join(', ')}. Run pnpm run design:generate.`)
}
if (mode === '--generate') console.log(`rasterize-brand-assets: generated ${String(stale.length)} image or icon file(s).`)

async function createMarkMask(input) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const backgroundCounts = new Map()
  const foregroundCounts = new Map()
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset + 3] < 245) continue
    const key = `${data[offset]},${data[offset + 1]},${data[offset + 2]}`
    if (data[offset] < 200 || data[offset + 1] < 200 || data[offset + 2] < 200) {
      backgroundCounts.set(key, (backgroundCounts.get(key) ?? 0) + 1)
    } else if (data[offset] > 230 && data[offset + 1] > 230 && data[offset + 2] > 230) {
      foregroundCounts.set(key, (foregroundCounts.get(key) ?? 0) + 1)
    }
  }
  const mostCommon = counts => [...counts].sort((left, right) => right[1] - left[1])[0]?.[0]
  const background = mostCommon(backgroundCounts)?.split(',').map(Number)
  const foreground = mostCommon(foregroundCounts)?.split(',').map(Number)
  if (background?.length !== 3 || foreground?.length !== 3) throw new Error('Delta brand source must contain a solid background and a light mark.')
  const delta = background.map((value, index) => foreground[index] - value)
  const norm = delta.reduce((sum, value) => sum + value * value, 0)
  if (norm === 0) throw new Error('Delta brand mark cannot be separated from its background.')
  const result = Buffer.alloc(info.width * info.height * 4)
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3] / 255
    const projection = data.slice(offset, offset + 3).reduce((sum, value, index) => sum + (value - background[index]) * delta[index], 0) / norm
    const markAlpha = Math.round(Math.max(0, Math.min(1, projection)) * alpha * 255)
    result[offset] = 255
    result[offset + 1] = 255
    result[offset + 2] = 255
    result[offset + 3] = markAlpha
  }
  return sharp(result, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()
}

async function createIco(sourcePng, sizes) {
  const entries = await Promise.all(sizes.map(async size => ({
    size,
    png: await sharp(sourcePng).resize(size, size).png({ compressionLevel: 9 }).toBuffer(),
  })))
  const headerLength = 6 + entries.length * 16
  const header = Buffer.alloc(headerLength)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  let offset = headerLength
  entries.forEach((entry, index) => {
    const at = 6 + index * 16
    header.writeUInt8(entry.size % 256, at)
    header.writeUInt8(entry.size % 256, at + 1)
    header.writeUInt8(0, at + 2)
    header.writeUInt8(0, at + 3)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(entry.png.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += entry.png.length
  })
  return Buffer.concat([header, ...entries.map(entry => entry.png)])
}
