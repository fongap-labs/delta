/** Feature client styles color through ui-theme aliases, never static palette steps or literal colors. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { getDesignTokenValue } from '../src/generated/design-token-values.ts'
import { packageFiles, parseRules } from './stylesheet-scan.ts'

/**
 * Files whose colors are owned artwork or run before ui-theme loads, keyed by
 * repo-relative suffix.
 */
const EXEMPT_FILES: Record<string, string> = {
  'packages/client/ui-primitives/src/FileTypeIcon.module.css': 'file-type artwork palette',
  'packages/client/ui-primitives/src/FileTypeIcon.tsx': 'file-type artwork palette',
  'packages/client/ui-primitives/src/ansi.ts': 'ANSI SGR palette mapping',
  'packages/client/web/src/boot-page.module.css': 'boot page paints before ui-theme loads',
  'packages/client/web/src/base.css': 'shell fallbacks before ui-theme loads',
}

/** Alpha masks and box-shadow ink are geometry, not themed surface or label colors. */
const EXEMPT_PROPERTIES = /^(-webkit-)?mask(-image)?$|^box-shadow$/

/** Hex, color-function, and `white`/`black` literals; other CSS named colors are outside this check. */
const LITERAL_COLOR = new RegExp([
  String.raw`#[0-9a-f]{3,8}\b`,
  String.raw`\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|light-dark)\([^)]*\)`,
  String.raw`(?<![\w-])(white|black)(?![\w-])`,
].join('|'), 'gi')

/** Whether a matched literal has zero alpha, so it paints nothing in any palette. */
function transparentLiteral(literal: string): boolean {
  return /\/\s*0(\.0*)?%?\s*\)$|^(rgba|hsla)\(([^,]*,){3}\s*0(\.0*)?%?\s*\)$/i.test(literal)
}

/** Whether a file is listed in {@link EXEMPT_FILES}. */
function exempt(file: string): boolean {
  return Object.keys(EXEMPT_FILES).some(suffix => file.endsWith(suffix))
}

/**
 * Color violations in one stylesheet.
 * @param css - stylesheet text.
 * @returns `selector { property: value }` descriptions of each violating declaration.
 */
function colorViolations(css: string): string[] {
  return parseRules(css).flatMap(rule => rule.declarations
    .filter(([property, value]) => !EXEMPT_PROPERTIES.test(property) && (
      value.includes('--delta-static-')
      || [...value.matchAll(LITERAL_COLOR)].some(([literal = '']) => !transparentLiteral(literal))
    ))
    .map(([property, value]) => `${rule.selectors.join(', ')} { ${property}: ${value} }`))
}

/** Stylesheets, scripts and manifests under packages/, collected in one directory walk shared by every test. */
const scanned = packageFiles(name => name === 'package.json' || name.endsWith('.css') || /\.tsx?$/.test(name))
const stylesheets = scanned.filter(file => file.endsWith('.css'))
const scripts = scanned.filter(file => /\.tsx?$/.test(file))

/** Package roots outside packages/client whose manifest declares `dsh.client`. */
const roots = scanned.filter(file => file.endsWith('/package.json')).flatMap((file) => {
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as { dsh?: { client?: object } }
  return manifest.dsh?.client === undefined ? [] : [file.slice(0, -'package.json'.length)]
})

/** Whether a file is feature source covered by the checks: Client package `src/`, not ui-theme sheets or exemptions. */
function featureSource(file: string): boolean {
  return (file.includes('/packages/client/') || roots.some(root => file.startsWith(root)))
    && file.includes('/src/')
    && !file.includes('/packages/client/ui-theme/src/styles/')
    && !exempt(file)
}

it('rejects static palette steps and literal colors outside box shadows, masks and alpha-0 literals', () => {
  expect(colorViolations(`
    .a { color: var(--delta-static-blue-500); }
    .b { background: #2C2C2E; }
    .c { border-color: rgb(255 255 255 / 0.55); }
    .d { --local: color-mix(in srgb, var(--delta-static-neutral-00) 5%, transparent); }
    .e { color: rgb(0, 0, 0); }
    .f { fill: white; }
    .g { color: oklch(70% 0.1 250); }
  `)).toEqual([
    '.a { color: var(--delta-static-blue-500) }',
    '.b { background: #2C2C2E }',
    '.c { border-color: rgb(255 255 255 / 0.55) }',
    '.d { --local: color-mix(in srgb, var(--delta-static-neutral-00) 5%, transparent) }',
    '.e { color: rgb(0, 0, 0) }',
    '.f { fill: white }',
    '.g { color: oklch(70% 0.1 250) }',
  ])
  expect(colorViolations(`
    .a { color: var(--delta-alias-label-primary); }
    .b { box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12); }
    .c { mask-image: linear-gradient(#000, transparent); }
    .d { border-left: 3px solid rgb(255 255 255 / 0); }
    .e { border-color: rgba(0, 0, 0, 0); transition: var(--white-space, none); }
  `)).toEqual([])
})

it('keeps feature stylesheets on alias tokens', () => {
  const files = stylesheets.filter(featureSource)
  expect(files.length).toBeGreaterThan(0)
  const failures = files.flatMap(file => colorViolations(readFileSync(file, 'utf8')).map(violation => `${file}: ${violation}`))
  expect(failures).toEqual([])
})

it('keeps the product accent on the Delta palette in both themes', () => {
  const theme = readFileSync(new URL('../src/styles/design-platform.css', import.meta.url), 'utf8')
  expect(theme).toContain('--delta-color-brand-primary-light: #2458CC;')
  expect(theme).toContain('--delta-color-brand-primary-dark: #7DA6F5;')
  expect(theme).toContain('--delta-color-brand-dark: #1D47A6;')
  expect(theme).toContain('--delta-color-brand-light: #E8EFFC;')
  expect(theme).toContain('--delta-color-brand-primary-hover-light: var(--delta-color-brand-dark);')
  expect(theme).toContain('--delta-color-brand-primary-hover-dark: #96B7F7;')
  expect(theme).toContain('--delta-alias-brand-primary: var(--delta-color-brand-primary-light);')
  expect(theme).toContain('--delta-alias-brand-primary: var(--delta-color-brand-primary-dark);')
  expect(theme).toContain('--delta-alias-bg-base: var(--delta-static-neutral-bluish-55);')
  expect(theme).toContain('--delta-alias-bg-base: var(--delta-static-neutral-bluish-900);')
  expect(theme.match(/--delta-alias-state-business-primary: var\(--delta-alias-brand-primary\);/g)).toHaveLength(2)
  expect(theme).not.toMatch(/#(?:286f78|60b4bf|205c63|79c2ca)/i)
})

function rgbChannels(value: string): readonly [number, number, number] {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value)
  if (hex !== null) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16)]
  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(value)
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  throw new Error(`Cannot parse design token color: ${value}`)
}

function relativeLuminance(value: string): number {
  const channels = rgbChannels(value).map(channel => channel / 255)
    .map(channel => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

function contrastRatio(first: string, second: string): number {
  const one = relativeLuminance(first)
  const other = relativeLuminance(second)
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
}

it('meets WCAG 2.2 AA contrast for brand actions, links, and focus rings in both themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    const token = (name: Parameters<typeof getDesignTokenValue>[0]) => getDesignTokenValue(name, theme)
    const surface = token('--delta-alias-bg-base')
    const layer = token('--delta-alias-bg-layer-1')
    const primary = token('--delta-color-brand-primary')
    const link = token('--delta-alias-link')
    const fill = token('--delta-alias-button-primary-fill')
    const hover = token('--delta-alias-button-primary-hover')
    const foreground = token('--delta-alias-label-primary-foreground')
    const ring = token('--delta-alias-state-focus-ring')
    expect(primary.toLowerCase()).toBe(theme === 'light' ? '#2458cc' : '#7da6f5')
    expect(link.toLowerCase()).toBe(theme === 'light' ? '#2458cc' : '#7da6f5')
    expect(contrastRatio(link, surface)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(link, layer)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(primary, layer)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(fill, foreground)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(hover, foreground)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ring, surface)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(ring, layer)).toBeGreaterThanOrEqual(3)
  }
})

it('keeps static palette steps out of feature scripts', () => {
  const files = scripts.filter(file => !file.endsWith('.d.ts')
    && !file.includes('/packages/client/ui-theme/src/generated/')
    && featureSource(file))
  expect(files.length).toBeGreaterThan(0)
  expect(files.filter(file => readFileSync(file, 'utf8').includes('--delta-static-'))).toEqual([])
})

it('names an existing file for every exemption', () => {
  for (const suffix of Object.keys(EXEMPT_FILES)) expect(scanned.some(file => file.endsWith(suffix)), suffix).toBe(true)
})
