import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'

const assets = join(import.meta.dirname, '../installer/assets')
const mode = process.argv[2]
if (mode !== '--generate' && mode !== '--check') throw new Error('Usage: rasterize-installer-brand.mjs <--generate|--check>.')

const outputs = [
  ['brand.svg', 'brand.png', 600, 196],
  ['brand.svg', 'brand-2x.png', 1200, 392],
  ['brand-dark.svg', 'brand-dark.png', 600, 196],
  ['brand-dark.svg', 'brand-dark-2x.png', 1200, 392],
  ['uninstaller-sidebar.svg', 'uninstaller-sidebar.png', 164, 314],
]

const stale = []
for (const [sourceName, outputName, width, height] of outputs) {
  const source = await readFile(join(assets, sourceName))
  const rendered = await sharp(source).resize(width, height, { fit: 'fill' }).png({ compressionLevel: 9 }).toBuffer()
  const outputPath = join(assets, outputName)
  let existing
  try { existing = await readFile(outputPath) } catch (missingAsset) { void missingAsset /* The asset is generated on first run. */ }
  if (existing?.equals(rendered)) continue
  stale.push(outputName)
  if (mode === '--generate') await writeFile(outputPath, rendered)
}

if (mode === '--check' && stale.length > 0) {
  throw new Error(`Installer brand assets are stale: ${stale.join(', ')}. Run pnpm run design:generate.`)
}
if (mode === '--generate') console.log(`rasterize-installer-brand: generated ${String(stale.length)} image(s).`)
