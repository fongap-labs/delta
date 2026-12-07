import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BRAND_SOURCE = fileURLToPath(new URL('../../../packages/client/ui-theme/generated/brand/delta-logo.png', import.meta.url))
export const ICON_OUTPUT_DIRECTORY = fileURLToPath(new URL('../public/', import.meta.url))
export const MASKABLE_ARTWORK_SCALE = 0.82
export const MASKABLE_SAFE_RADIUS_RATIO = 0.4

export interface AppIconVariant {
  readonly file: string
  readonly size: number
  readonly kind: 'rounded' | 'tile' | 'maskable'
}

export const APP_ICON_VARIANTS: readonly AppIconVariant[] = [
  { file: 'icon-192.png', size: 192, kind: 'rounded' },
  { file: 'icon-512.png', size: 512, kind: 'rounded' },
  { file: 'icon-maskable-512.png', size: 512, kind: 'maskable' },
  { file: 'apple-touch-icon.png', size: 180, kind: 'tile' },
]

async function renderPng(source: Buffer, variant: AppIconVariant, background: string): Promise<Buffer> {
  const { default: sharp } = await import('sharp')
  if (variant.kind === 'maskable') {
    const artworkSize = Math.round(variant.size * MASKABLE_ARTWORK_SCALE)
    const artwork = await sharp(source).resize(artworkSize, artworkSize).png().toBuffer()
    return sharp({
      create: { width: variant.size, height: variant.size, channels: 4, background },
    }).composite([{
      input: artwork,
      left: Math.floor((variant.size - artworkSize) / 2),
      top: Math.floor((variant.size - artworkSize) / 2),
    }]).png().toBuffer()
  }
  const image = sharp(source).resize(variant.size, variant.size)
  return (variant.kind === 'tile' ? image.flatten({ background }) : image).png().toBuffer()
}

export async function renderAppIcons(source: Buffer): Promise<readonly { variant: AppIconVariant; png: Buffer }[]> {
  const { default: sharp } = await import('sharp')
  const metadata = await sharp(source).metadata()
  if (metadata.width !== 512 || metadata.height !== 512 || metadata.format !== 'png') {
    throw new Error('Delta app icon source must be a 512 × 512 PNG')
  }
  const pixel = await sharp(source).extract({ left: 256, top: 16, width: 1, height: 1 }).removeAlpha().raw().toBuffer()
  const background = `#${[...pixel].map(value => value.toString(16).padStart(2, '0')).join('')}`
  return Promise.all(APP_ICON_VARIANTS.map(async variant => ({
    variant,
    png: await renderPng(source, variant, background),
  })))
}

async function main(): Promise<void> {
  const icons = await renderAppIcons(await readFile(BRAND_SOURCE))
  await Promise.all(icons.map(({ variant, png }) => writeFile(resolve(ICON_OUTPUT_DIRECTORY, variant.file), png)))
  console.info(`Delta app icons: wrote ${icons.map(icon => icon.variant.file).join(', ')}`)
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) await main()
