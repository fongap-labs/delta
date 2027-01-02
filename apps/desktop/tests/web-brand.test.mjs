import assert from 'node:assert/strict'
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyDeltaWebBranding } from '../../web/scripts/apply-delta-web-brand.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const brandDirectory = join(repoRoot, 'resources', 'brand')
const workRoot = join(repoRoot, '.work')

test('packaged DSH Web frontend uses the Delta favicon and install icons', t => {
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'web-brand-contract-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const distDirectory = join(root, 'dist')
  mkdirSync(distDirectory)
  const layoutBundlePath = join(root, 'layout', 'client.js')
  mkdirSync(join(root, 'layout'))
  const index = [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <link rel="apple-touch-icon" href="./apple-touch-icon.png" />',
    '    <link rel="icon" type="image/svg+xml" href="./favicon-dark.svg" media="(prefers-color-scheme: dark)" />',
    '    <link rel="icon" type="image/svg+xml" href="./favicon.svg" media="(prefers-color-scheme: light)" />',
    '    <meta name="apple-mobile-web-app-title" content="DSH" />',
    '    <title>DeepSeek Harness</title>',
    '  </head>',
    '</html>',
    '',
  ].join('\n')
  const manifest = {
    name: 'DeepSeek Harness',
    short_name: 'DSH',
    icons: [{ src: 'icon-192.png', sizes: '192x192' }],
  }
  writeFileSync(join(distDirectory, 'index.html'), index)
  writeFileSync(join(distDirectory, 'manifest.webmanifest'), JSON.stringify(manifest))
  const layoutBundle = [
    'const productTitle=`DeepSeek Harness`',
    'const SIDEBAR_MIN=264;',
    'const RIGHTBAR_MIN=300;',
    'const RIGHTBAR_DEFAULT_RATIO=.45;',
    'layoutInfo.sidebar===0?280;layoutInfo.sidebar===0?280;',
    'clampWidth(sidebar,264,420);clampWidth(sidebar,264,420);',
    'sidebar<=0?280;',
    'clampWidth(rightbar,300,320);',
    'clampWidth(rightbarPreference,300,320);',
    'Math.max(300,Math.round(1));Math.max(300,Math.round(1));',
  ].join('')
  writeFileSync(layoutBundlePath, layoutBundle)

  applyDeltaWebBranding({ distDirectory, brandDirectory, layoutBundlePath, productName: 'Delta' })

  const brandedIndex = readFileSync(join(distDirectory, 'index.html'), 'utf8')
  assert.match(brandedIndex, /rel="icon" href="\.\/delta-favicon\.ico"/)
  assert.match(brandedIndex, /rel="apple-touch-icon" href="\.\/delta-logo-256x256\.png"/)
  assert.match(brandedIndex, /apple-mobile-web-app-title" content="Delta"/)
  assert.match(brandedIndex, /<title>Delta<\/title>/)
  assert.doesNotMatch(brandedIndex, /DeepSeek Harness|content="DSH"|favicon-dark\.svg|favicon\.svg/)
  const brandedLayout = readFileSync(layoutBundlePath, 'utf8')
  assert.match(brandedLayout, /const productTitle=`Delta`/)
  assert.match(brandedLayout, /const SIDEBAR_MIN=220;/)
  assert.match(brandedLayout, /const RIGHTBAR_MIN=264;/)

  const brandedManifest = JSON.parse(readFileSync(join(distDirectory, 'manifest.webmanifest'), 'utf8'))
  assert.equal(brandedManifest.name, 'Delta')
  assert.equal(brandedManifest.short_name, 'Delta')
  assert.deepEqual(brandedManifest.icons.map(icon => icon.src), [
    './delta-logo-256x256.png',
    './delta-logo-512x512.png',
  ])
  for (const [target, source] of [
    ['delta-favicon.ico', 'delta.ico'],
    ['delta-logo-256x256.png', 'delta-logo-256x256.png'],
    ['delta-logo-512x512.png', 'delta-logo-512x512.png'],
  ]) {
    assert.deepEqual(
      readFileSync(join(distDirectory, target)),
      readFileSync(join(brandDirectory, source)),
      `packaged asset differs from resources/brand/${source}`,
    )
  }
})

test('web brand update rejects unexpected upstream markup before changing it', t => {
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'web-brand-drift-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const distDirectory = join(root, 'dist')
  mkdirSync(distDirectory)
  writeFileSync(join(distDirectory, 'index.html'), '<title>Changed upstream title</title>\n')
  writeFileSync(join(distDirectory, 'manifest.webmanifest'), '{}\n')

  assert.throws(
    () => applyDeltaWebBranding({ distDirectory, brandDirectory, productName: 'Delta' }),
    /Unexpected DSH Web brand source/,
  )
  assert.equal(readFileSync(join(distDirectory, 'index.html'), 'utf8'), '<title>Changed upstream title</title>\n')
})

test('web brand update rejects unexpected compiled client title before changing assets', t => {
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'web-brand-client-drift-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const distDirectory = join(root, 'dist')
  const layoutBundlePath = join(root, 'layout', 'client.js')
  mkdirSync(distDirectory)
  mkdirSync(join(root, 'layout'))
  const index = [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <link rel="apple-touch-icon" href="./apple-touch-icon.png" />',
    '    <link rel="icon" type="image/svg+xml" href="./favicon-dark.svg" media="(prefers-color-scheme: dark)" />',
    '    <link rel="icon" type="image/svg+xml" href="./favicon.svg" media="(prefers-color-scheme: light)" />',
    '    <meta name="apple-mobile-web-app-title" content="DSH" />',
    '    <title>DeepSeek Harness</title>',
    '  </head>',
    '</html>',
    '',
  ].join('\n')
  writeFileSync(join(distDirectory, 'index.html'), index)
  writeFileSync(join(distDirectory, 'manifest.webmanifest'), '{}\n')
  writeFileSync(layoutBundlePath, 'const productTitle=`Updated upstream brand`')

  assert.throws(
    () => applyDeltaWebBranding({ distDirectory, brandDirectory, layoutBundlePath, productName: 'Delta' }),
    /Unexpected DSH Web brand source: client document title/,
  )
  assert.equal(readFileSync(join(distDirectory, 'index.html'), 'utf8'), index)
  assert.equal(readFileSync(layoutBundlePath, 'utf8'), 'const productTitle=`Updated upstream brand`')
  assert.equal(readFileSync(join(distDirectory, 'manifest.webmanifest'), 'utf8'), '{}\n')
})
