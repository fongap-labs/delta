import {
  copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

function replaceOnce(source, before, after, label) {
  const index = source.indexOf(before)
  if (index < 0 || source.indexOf(before, index + before.length) >= 0) {
    throw new Error(`Unexpected DSH Web brand source: ${label}`)
  }
  return `${source.slice(0, index)}${after}${source.slice(index + before.length)}`
}

function replaceFile(path, contents) {
  const temporary = join(dirname(path), `.${process.pid}.${path.split(/[\\/]/).at(-1)}.tmp`)
  try {
    writeFileSync(temporary, contents, { flag: 'wx' })
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

export function applyDeltaWebBranding({ distDirectory, brandDirectory, layoutBundlePath, productName }) {
  if (typeof productName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 .-]*$/.test(productName)) {
    throw new Error('Delta product name is invalid.')
  }

  const sourceAssets = {
    'delta-favicon.ico': 'delta.ico',
    'delta-logo-256x256.png': 'delta-logo-256x256.png',
    'delta-logo-512x512.png': 'delta-logo-512x512.png',
  }
  for (const [target, source] of Object.entries(sourceAssets)) {
    const sourcePath = join(brandDirectory, source)
    const targetPath = join(distDirectory, target)
    if (!existsSync(sourcePath)) throw new Error(`Delta brand asset is missing: ${source}`)
    if (existsSync(targetPath)) throw new Error(`Delta brand asset destination already exists: ${target}`)
  }

  const indexPath = join(distDirectory, 'index.html')
  let index = requireText(indexPath)
  index = replaceOnce(
    index,
    '<link rel="apple-touch-icon" href="./apple-touch-icon.png" />',
    '<link rel="apple-touch-icon" href="./delta-logo-256x256.png" />',
    'apple touch icon',
  )
  index = replaceOnce(
    index,
    '<link rel="icon" type="image/svg+xml" href="./favicon-dark.svg" media="(prefers-color-scheme: dark)" />',
    '<link rel="icon" href="./delta-favicon.ico" />',
    'dark favicon link',
  )
  index = replaceOnce(
    index,
    '<link rel="icon" type="image/svg+xml" href="./favicon.svg" media="(prefers-color-scheme: light)" />',
    '<link rel="icon" href="./delta-favicon.ico" />',
    'light favicon link',
  )
  index = replaceOnce(index, '<meta name="apple-mobile-web-app-title" content="DSH" />', `<meta name="apple-mobile-web-app-title" content="${productName}" />`, 'mobile title')
  index = replaceOnce(index, '<title>DeepSeek Harness</title>', `<title>${productName}</title>`, 'page title')

  const layoutBundle = replaceOnce(
    requireText(layoutBundlePath),
    'const productTitle=`DeepSeek Harness`',
    `const productTitle=\`${productName}\``,
    'client document title',
  )

  const manifestPath = join(distDirectory, 'manifest.webmanifest')
  const manifest = JSON.parse(requireText(manifestPath))
  manifest.name = productName
  manifest.short_name = productName
  manifest.icons = [
    {
      src: './delta-logo-256x256.png',
      sizes: '256x256',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: './delta-logo-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    },
  ]

  replaceFile(indexPath, index)
  replaceFile(layoutBundlePath, layoutBundle)
  replaceFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  for (const [target, source] of Object.entries(sourceAssets)) {
    copyFileSync(join(brandDirectory, source), join(distDirectory, target))
  }
}

function requireText(path) {
  if (!existsSync(path)) throw new Error(`DSH Web brand source is missing: ${path}`)
  return readFileSync(path, 'utf8')
}
