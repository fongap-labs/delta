import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { renderAppIcons } from '../apps/web/scripts/render-app-icons.ts'
import { packIco, renderTrayIconEntries } from '../apps/desktop/scripts/render-tray-icon.ts'

const root = resolve(import.meta.dirname, '..')
const require = createRequire(resolve(root, 'apps/desktop/package.json'))
const sharp = require('sharp')
const mode = process.argv[2]
if (mode !== '--generate' && mode !== '--check') throw new Error('Usage: rasterize-brand-assets.mjs <--generate|--check>.')

const primitive = JSON.parse(await readFile(resolve(root, 'packages/client/ui-theme/tokens/primitive.json'), 'utf8'))
const brandPrimaryLight = primitive.brand.primary.light
const brandPrimaryDark = primitive.brand.primary.dark
const brandDeep = primitive.colors['--delta-color-brand-dark']
const brandPale = primitive.colors['--delta-color-brand-light']
const iconForeground = primitive.brand.iconForeground
if (!/^#[\da-f]{6}$/i.test(brandPrimaryLight) || !/^#[\da-f]{6}$/i.test(brandPrimaryDark)
  || !/^#[\da-f]{6}$/i.test(brandDeep) || !/^#[\da-f]{6}$/i.test(brandPale) || !/^#[\da-f]{6}$/i.test(iconForeground)) {
  throw new Error('Delta brand tokens must define six-digit hex colors before generating assets.')
}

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
const { png: mark512, background, foreground } = await createMarkMask(logo512)
const mark256 = await sharp(mark512).resize(256, 256).png({ compressionLevel: 9 }).toBuffer()
if (background.toLowerCase() !== brandPrimaryLight.toLowerCase()
  || foreground.toLowerCase() !== iconForeground.toLowerCase()) {
  throw new Error('Delta brand source colors must match the registered brand primary and icon foreground tokens.')
}
const logoLight = await recolorMark(mark512, brandPrimaryLight)
const logoDark = await recolorMark(mark512, brandPrimaryDark)
const logoInverted = await createInverseLogo(logo512, mark512, brandPrimaryLight)
const iconSizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256, 512]
const sizedLogos = new Map()
for (const size of iconSizes) {
  sizedLogos.set(size, size === 512
    ? logo512
    : await sharp(logo512).resize(size, size).png({ compressionLevel: 9 }).toBuffer())
}
const webIcons = await renderAppIcons(logo512)

const logoData = `data:image/png;base64,${logo512.toString('base64')}`
const svg = (withTrayGlyph = false) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${withTrayGlyph ? '<g id="tray-glyph">' : ''}<image href="${logoData}" width="1024" height="1024"/>${withTrayGlyph ? '</g>' : ''}</svg>\n`

const appIcon = svg()
const windowsIcon = svg(true)
const outputs = new Map([
  ['packages/client/ui-theme/generated/brand/delta-logo.png', logo512],
  ['packages/client/ui-theme/generated/brand/delta-mark.png', mark512],
  ['packages/client/ui-theme/generated/brand/delta-logo-light.png', logoLight],
  ['packages/client/ui-theme/generated/brand/delta-logo-dark.png', logoDark],
  ['packages/client/ui-theme/generated/brand/delta-logo-inverted.png', logoInverted],
  ...iconSizes.map(size => [`packages/client/ui-theme/generated/brand/sizes/delta-logo-${size}.png`, sizedLogos.get(size)]),
  ['packages/client/ui-brand-official/src/client/assets/delta-logo-256x256.png', logo256],
  ['packages/client/ui-settings-account/src/client/assets/tray-template.png', mark256],
  ['apps/web/public/apple-touch-icon.png', webIcons.find(icon => icon.variant.file === 'apple-touch-icon.png').png],
  ['apps/web/public/icon-192.png', webIcons.find(icon => icon.variant.file === 'icon-192.png').png],
  ['apps/web/public/icon-512.png', webIcons.find(icon => icon.variant.file === 'icon-512.png').png],
  ['apps/web/public/icon-maskable-512.png', webIcons.find(icon => icon.variant.file === 'icon-maskable-512.png').png],
  ['apps/desktop/resources/icon.svg', Buffer.from(appIcon)],
  ['apps/desktop/resources/icon-windows.svg', Buffer.from(windowsIcon)],
  ['apps/desktop/resources/icon-macos.svg', Buffer.from(appIcon)],
  ['apps/desktop/resources/icon.png', icon],
  ['apps/desktop/resources/icon-windows.png', icon],
  ['apps/desktop/resources/icon-macos.png', icon],
  ['apps/desktop/resources/tray-windows.ico', packIco(await renderTrayIconEntries(Buffer.from(windowsIcon)))],
  ['apps/desktop/resources/delta-brand/delta-logo-256x256.png', logo256],
  ['apps/desktop/resources/delta-brand/delta-logo-512x512.png', logo512],
  ['apps/desktop/resources/delta-brand/tray-template.png', mark256],
  ['apps/desktop/resources/delta-brand/delta.ico',
    packIco(await renderTrayIconEntries(Buffer.from(windowsIcon), [16, 20, 24, 32, 48, 64, 96, 128, 256]))],
])

const stale = []
for (const [relativePath, expected] of outputs) {
  const path = resolve(root, relativePath)
  let existing
  try { existing = await readFile(path) } catch (missingOutput) { void missingOutput /* The generator creates missing output. */ }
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

function parseColor(value) {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value)
  if (match === null) throw new Error(`Invalid brand color: ${value}`)
  return [match[1], match[2], match[3]].map(part => parseInt(part, 16))
}

async function recolorMark(maskPng, color) {
  const foregroundRgb = parseColor(color)
  const { data, info } = await sharp(maskPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const result = Buffer.alloc(data.length)
  for (let offset = 0; offset < data.length; offset += 4) {
    result[offset] = foregroundRgb[0]
    result[offset + 1] = foregroundRgb[1]
    result[offset + 2] = foregroundRgb[2]
    result[offset + 3] = data[offset + 3]
  }
  return sharp(result, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()
}

async function createInverseLogo(logoPng, maskPng, color) {
  const markRgb = parseColor(color)
  const logo = await sharp(logoPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const mask = await sharp(maskPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const result = Buffer.alloc(logo.data.length)
  for (let offset = 0; offset < logo.data.length; offset += 4) {
    const alpha = logo.data[offset + 3]
    if (alpha === 0) continue
    const coverage = mask.data[offset + 3] / alpha
    result[offset] = Math.round(255 * (1 - coverage) + markRgb[0] * coverage)
    result[offset + 1] = Math.round(255 * (1 - coverage) + markRgb[1] * coverage)
    result[offset + 2] = Math.round(255 * (1 - coverage) + markRgb[2] * coverage)
    result[offset + 3] = alpha
  }
  return sharp(result, { raw: { width: logo.info.width, height: logo.info.height, channels: 4 } })
    .png({ compressionLevel: 9 }).toBuffer()
}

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
  const backgroundKey = mostCommon(backgroundCounts)
  const foregroundKey = mostCommon(foregroundCounts)
  const backgroundValues = backgroundKey?.split(',').map(Number)
  const foregroundValues = foregroundKey?.split(',').map(Number)
  if (backgroundValues?.length !== 3 || foregroundValues?.length !== 3) throw new Error('Delta brand source must contain a solid background and a light mark.')
  const delta = backgroundValues.map((value, index) => foregroundValues[index] - value)
  const norm = delta.reduce((sum, value) => sum + value * value, 0)
  if (norm === 0) throw new Error('Delta brand mark cannot be separated from its background.')
  const result = Buffer.alloc(info.width * info.height * 4)
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3] / 255
    const projection = data.slice(offset, offset + 3).reduce((sum, value, index) => sum + (value - backgroundValues[index]) * delta[index], 0) / norm
    const markAlpha = Math.round(Math.max(0, Math.min(1, projection)) * alpha * 255)
    result[offset] = 255
    result[offset + 1] = 255
    result[offset + 2] = 255
    result[offset + 3] = markAlpha
  }
  const hex = values => `#${values.map(value => value.toString(16).padStart(2, '0')).join('')}`
  return {
    png: await sharp(result, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer(),
    background: hex(backgroundValues),
    foreground: hex(foregroundValues),
  }
}
