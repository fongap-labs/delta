import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { auditDesignSystem } from './design-system-audit.ts'
import { primitiveTokenEntries, requireValue } from './design-system-utils.ts'

const root = resolve(import.meta.dirname, '..')
const themeRoot = join(root, 'packages/client/ui-theme')
const paths = {
  primitive: join(themeRoot, 'tokens/primitive.json'),
  semantic: join(themeRoot, 'tokens/semantic.json'),
  component: join(themeRoot, 'tokens/component.json'),
  platform: join(themeRoot, 'tokens/platform/platform.json'),
  light: join(themeRoot, 'themes/light.json'),
  dark: join(themeRoot, 'themes/dark.json'),
  brandLogo: join(themeRoot, 'generated/brand/delta-logo.png'),
  css: join(themeRoot, 'src/styles/design-platform.css'),
  customMedia: join(themeRoot, 'generated/custom-media.css'),
  manifest: join(themeRoot, 'generated/tokens.json'),
  types: join(themeRoot, 'src/generated/design-tokens.ts'),
  tokenValues: join(themeRoot, 'src/generated/design-token-values.ts'),
  desktop: join(root, 'apps/desktop/src/generated/design-tokens.ts'),
  nsis: join(root, 'apps/desktop/installer/design-tokens.nsh'),
  nativeHeader: join(root, 'apps/desktop/installer/design-tokens.h'),
  installerBrand: join(root, 'apps/desktop/installer/assets/brand.svg'),
  installerBrandDark: join(root, 'apps/desktop/installer/assets/brand-dark.svg'),
  uninstallerSidebar: join(root, 'apps/desktop/installer/assets/uninstaller-sidebar.svg'),
  audit: join(themeRoot, 'generated/design-audit.json'),
}

interface PrimitiveSource {
  schemaVersion: 1
  brand: { primary: { light: string; dark: string }; iconForeground?: string }
  tokens: Record<string, string>
  colors: Record<string, string>
}

interface TokenSource {
  schemaVersion: 1
  tokens: string[]
}

interface ThemeSource {
  tokens: Record<string, string>
}

interface PlatformSource {
  schemaVersion: 1
  darwin: { light: Record<string, string>; dark: Record<string, string> }
}

interface Sources {
  primitive: PrimitiveSource
  semantic: TokenSource
  component: TokenSource
  platform: PlatformSource
  light: ThemeSource
  dark: ThemeSource
}

function readJson(path: string): unknown {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  return value
}

function loadSources(): Sources {
  return {
    primitive: readJson(paths.primitive) as PrimitiveSource,
    semantic: readJson(paths.semantic) as TokenSource,
    component: readJson(paths.component) as TokenSource,
    platform: readJson(paths.platform) as PlatformSource,
    light: readJson(paths.light) as ThemeSource,
    dark: readJson(paths.dark) as ThemeSource,
  }
}

function ensure(isSatisfied: boolean, message: string): asserts isSatisfied {
  if (!isSatisfied) throw new Error(message)
}

function namesByLayer(sources: Sources): Map<string, string> {
  const layers = new Map<string, string>()
  for (const [layer, names] of [['semantic', sources.semantic.tokens], ['component', sources.component.tokens]] as const) {
    ensure(Array.isArray(names) && names.every(name => /^--delta-[a-z0-9-]+$/.test(name)), `${layer} tokens must use canonical Delta names.`)
    for (const name of names) {
      ensure(!layers.has(name), `Token ${name} is declared in more than one layer.`)
      layers.set(name, layer)
    }
  }
  return layers
}

function namesWithPlatform(sources: Sources, layers: Map<string, string>): Map<string, string> {
  const names = new Map(layers)
  for (const tokenName of new Set([
    ...Object.keys(sources.platform.darwin.light),
    ...Object.keys(sources.platform.darwin.dark),
  ])) {
    ensure(/^--delta-[a-z0-9-]+$/.test(tokenName), `Platform token ${tokenName} must use the Delta namespace.`)
    if (!names.has(tokenName)) names.set(tokenName, 'platform')
  }
  return names
}

function cssValue(value: string, theme: 'light' | 'dark'): string {
  if (value === '{brand.primary}') return `var(--delta-color-brand-primary-${theme})`
  const reference = /^\{(--delta-[a-z0-9-]+)\}$/.exec(value)
  return reference === null ? value : `var(${reference[1]})`
}

function validateSources(sources: Sources): void {
  ensure((sources.primitive.schemaVersion as number) === 1, 'Unsupported primitive schema version.')
  ensure((sources.semantic.schemaVersion as number) === 1 && (sources.component.schemaVersion as number) === 1, 'Unsupported token schema version.')
  ensure((sources.platform.schemaVersion as number) === 1, 'Unsupported platform schema version.')
  ensure(/^#[\da-f]{6}$/i.test(sources.primitive.brand.primary.light), 'Light brand primary must be a six-digit hex color.')
  ensure(/^#[\da-f]{6}$/i.test(sources.primitive.brand.primary.dark), 'Dark brand primary must be a six-digit hex color.')
  ensure(sources.primitive.brand.iconForeground === undefined
    || /^#[\da-f]{6}$/i.test(sources.primitive.brand.iconForeground),
  'Brand icon foreground must be a six-digit hex color.')
  const layers = namesByLayer(sources)
  const publicLayers = namesWithPlatform(sources, layers)
  const primitiveNames = new Set([
    ...Object.keys(sources.primitive.tokens),
    ...Object.keys(sources.primitive.colors),
    '--delta-color-brand-primary-light',
    '--delta-color-brand-primary-dark',
  ])
  ensure([...primitiveNames].every(name => name.startsWith('--delta-')), 'Primitive token names must use the Delta namespace.')
  ensure([...primitiveNames].every(name => !layers.has(name)), 'Primitive names cannot overlap semantic or component names.')

  const requiredNames = [...layers.keys()].sort()
  for (const [theme, values] of [['light', sources.light.tokens], ['dark', sources.dark.tokens]] as const) {
    const actualNames = Object.keys(values).sort()
    ensure(JSON.stringify(actualNames) === JSON.stringify(requiredNames), `${theme} theme token contract does not match semantic and component layers.`)
  }

  const definitionsByTheme = new Map<'light' | 'dark', Map<string, string>>()
  for (const theme of ['light', 'dark'] as const) {
    const themeValues = theme === 'light' ? sources.light.tokens : sources.dark.tokens
    const definitions = new Map<string, string>([
      ...primitiveTokenEntries(sources),
      ['--delta-color-brand-primary-light', sources.primitive.brand.primary.light],
      ['--delta-color-brand-primary-dark', sources.primitive.brand.primary.dark],
      ...Object.entries(themeValues).map(([name, value]) => [name, cssValue(value, theme)] as const),
      ...Object.entries(sources.platform.darwin[theme]).map(([name, value]) => [name, cssValue(value, theme)] as const),
    ])
    definitionsByTheme.set(theme, definitions)
    const graph = new Map<string, string[]>()
    for (const [name, value] of definitions) {
      const references = [...value.matchAll(/var\(\s*(--delta-[a-z0-9-]+)/g)].map(match => requireValue(match[1]))
      const unknown = references.filter(reference => !definitions.has(reference))
      ensure(unknown.length === 0, `${theme} token ${name} references undefined token(s): ${unknown.join(', ')}.`)
      const layer = layers.get(name)
      for (const reference of references) {
        const targetLayer = layers.get(reference)
        if (layer === 'semantic') ensure(targetLayer !== 'component', `Semantic token ${name} cannot reference component token ${reference}.`)
        if (layer === 'component') ensure(targetLayer !== 'component', `Component token ${name} cannot reference component token ${reference}.`)
      }
      graph.set(name, references)
    }

    const visiting = new Set<string>()
    const visited = new Set<string>()
    const visit = (name: string): void => {
      if (visited.has(name)) return
      ensure(!visiting.has(name), `${theme} token reference cycle includes ${name}.`)
      visiting.add(name)
      for (const reference of graph.get(name) ?? []) visit(reference)
      visiting.delete(name)
      visited.add(name)
    }
    for (const name of graph.keys()) visit(name)
  }

  for (const name of Object.keys(sources.platform.darwin.light)) {
    ensure(publicLayers.has(name), `Platform token ${name} is not part of the public token contract.`)
  }
  const output = generateOutputs(sources, publicLayers)
  const cssSource = requireValue(output[paths.css])
  ensure(!/--(?:dsw|dsh|dsl|ds)-[a-z0-9-]+/i.test(cssSource), 'Generated styles cannot declare historical token namespaces.')
  ensure(!/--delta-static-deepseek-/i.test(cssSource), 'Generated styles cannot declare DeepSeek palette tokens.')
}

function generatedHeader(kind: string): string {
  return `/* Generated by pnpm run design:generate (${kind}); do not edit. */\n`
}

function declarations(values: Record<string, string>, theme: 'light' | 'dark'): string[] {
  return Object.entries(values).sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `  ${name}: ${cssValue(value, theme)};`)
}

function quoteTypeScriptString(value: string): string {
  const escaped = value.replace(/[\u0000-\u001f\\'\u2028\u2029]/g, (character) => {
    switch (character) {
      case '\\': return '\\\\'
      case "'": return "\\'"
      case '\0': return '\\0'
      case '\b': return '\\b'
      case '\t': return '\\t'
      case '\n': return '\\n'
      case '\v': return '\\v'
      case '\f': return '\\f'
      case '\r': return '\\r'
      case '\u2028': return '\\u2028'
      case '\u2029': return '\\u2029'
      default: return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
    }
  })
  return `'${escaped}'`
}

/** Stringify JSON while keeping the runtime possibility of an unserializable value visible. */
function stringifyJson(value: unknown): string | undefined {
  const result: unknown = JSON.stringify(value, null, 2)
  return typeof result === 'string' ? result : undefined
}

function stringifyTypeScript(value: unknown): string {
  const json = stringifyJson(value)
  ensure(json !== undefined, 'Cannot serialize an undefined TypeScript design output.')
  const serialized = json.replace(/"(?:\\.|[^"\\])*"/g, literal => quoteTypeScriptString(JSON.parse(literal) as string))
  return serialized.replace(/\n(\s*)([\]}])/g, ',\n$1$2')
}

function generateOutputs(sources: Sources, layers: Map<string, string>): Record<string, string> {
  const primitiveValues = {
    ...sources.primitive.tokens,
    ...sources.primitive.colors,
    '--delta-color-brand-primary-light': sources.primitive.brand.primary.light,
    '--delta-color-brand-primary-dark': sources.primitive.brand.primary.dark,
  }
  const lightValues = sources.light.tokens
  const darkValues = sources.dark.tokens
  const css = [
    generatedHeader('design tokens'),
    ':root {',
    ...declarations(primitiveValues, 'light'),
    '}',
    '',
    'body {',
    ...declarations(lightValues, 'light'),
    '  background-color: var(--delta-alias-bg-base);',
    '}',
    '',
    'body[data-delta-dark-theme] {',
    ...declarations(darkValues, 'dark'),
    '}',
    '',
    "html[data-platform='darwin'] body {",
    ...declarations(sources.platform.darwin.light, 'light'),
    '}',
    '',
    "html[data-platform='darwin'] body[data-delta-dark-theme] {",
    ...declarations(sources.platform.darwin.dark, 'dark'),
    '}',
    '',
  ].join('\n')
  const customMedia = [
    generatedHeader('custom media breakpoints').trimEnd(),
    ...Object.entries(sources.primitive.tokens)
      .filter(([name]) => name.startsWith('--delta-breakpoint-'))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => {
        ensure(/^\d+(?:\.\d+)?px$/.test(value), `Breakpoint token ${name} must use px units.`)
        return `@custom-media ${name} (max-width: ${value});`
      }),
    '',
  ].join('\n')

  const tokenNames = [...layers.keys()].sort()
  const types = [
    generatedHeader('public design token types').trimEnd(),
    '',
    '/** Every declared design-token name. */',
    `export const DESIGN_TOKEN_NAMES = ${stringifyTypeScript(tokenNames)} as const`,
    '/** One declared design-token name. */',
    'export type DesignTokenName = typeof DESIGN_TOKEN_NAMES[number]',
    '',
  ].join('\n')
  const themeSnapshots = Object.fromEntries((['light', 'dark'] as const).map(theme => [
    theme,
    Object.fromEntries(tokenNames
      .filter(name => name in (theme === 'light' ? sources.light.tokens : sources.dark.tokens)
        || name in sources.platform.darwin[theme])
      .map(name => [name, resolveThemeToken(sources, theme, name)])),
  ]))
  const tokenValues = [
    generatedHeader('resolved TypeScript design values').trimEnd(),
    "import type { DesignTokenName } from './design-tokens.ts'",
    '',
    '/** The theme whose resolved token values this module carries. */',
    "export type DesignTokenTheme = 'light' | 'dark'",
    '/** Resolved design-token values, by theme. */',
    'export const DESIGN_TOKEN_VALUES = ' + stringifyTypeScript(themeSnapshots)
      + ' as const satisfies Readonly<Record<DesignTokenTheme, Readonly<Partial<Record<DesignTokenName, string>>>>>',
    '',
    '/**',
    ' * Resolve one token to its declared value.',
    ' * @param name - the token name to resolve.',
    ' * @param theme - the theme whose value applies.',
    ' * @returns the declared value.',
    ' */',
    'export function getDesignTokenValue(name: DesignTokenName, theme: DesignTokenTheme): string {',
    '  const values: Readonly<Partial<Record<DesignTokenName, string>>> = DESIGN_TOKEN_VALUES[theme]',
    '  const value = values[name]',
    '  if (value === undefined) throw new TypeError(`Design token ${name} is not defined for the ${theme} theme.`)',
    '  return value',
    '}',
    '',
    '/**',
    ' * Resolve one token to its numeric value, dropping a pixel unit.',
    ' * @param name - the token name to resolve.',
    ' * @param theme - the theme whose value applies.',
    ' * @returns the numeric value.',
    ' */',
    'export function getDesignTokenNumber(name: DesignTokenName, theme: DesignTokenTheme): number {',
    '  const value = getDesignTokenValue(name, theme)',
    '  if (!/^-?\\d+(?:\\.\\d+)?(?:px)?$/.test(value)) throw new TypeError(`Design token ${name} is not a numeric value.`)',
    "  return Number(value.replace(/px$/i, ''))",
    '}',
    '',
    '/**',
    ' * Snapshot every resolved value of one theme.',
    ' * @param theme - the theme to snapshot.',
    ' * @returns a frozen copy of that theme\'s values.',
    ' */',
    'export function getDesignTokenSnapshot(theme: DesignTokenTheme): Readonly<Partial<Record<DesignTokenName, string>>> {',
    '  return Object.freeze({ ...DESIGN_TOKEN_VALUES[theme] })',
    '}',
    '',
  ].join('\n')
  const desktop = [
    generatedHeader('desktop design adapter').trimEnd(),
    '',
    'export type DesktopDesignTheme = \'light\' | \'dark\'',
    'export const DESKTOP_DESIGN = {',
    '  colors: {',
    '    light: { background: ' + quoteTypeScriptString(resolveThemeToken(sources, 'light', '--delta-alias-bg-base')) + ', foreground: ' + quoteTypeScriptString(resolveThemeToken(sources, 'light', '--delta-alias-label-primary')) + ' },',
    '    dark: { background: ' + quoteTypeScriptString(resolveThemeToken(sources, 'dark', '--delta-alias-bg-base')) + ', foreground: ' + quoteTypeScriptString(resolveThemeToken(sources, 'dark', '--delta-alias-label-primary')) + ' },',
    '  },',
    '  windows: {',
    `    width: ${tokenNumber(sources, 'light', '--delta-desktop-main-window-width')},`,
    `    height: ${tokenNumber(sources, 'light', '--delta-desktop-main-window-height')},`,
    `    minWidth: ${tokenNumber(sources, 'light', '--delta-desktop-main-window-min-width')},`,
    `    minHeight: ${tokenNumber(sources, 'light', '--delta-desktop-main-window-min-height')},`,
    `    policyWidth: ${tokenNumber(sources, 'light', '--delta-desktop-policy-login-window-width')},`,
    `    policyHeight: ${tokenNumber(sources, 'light', '--delta-desktop-policy-login-window-height')},`,
    `    titlebarHeight: ${tokenNumber(sources, 'light', '--delta-desktop-titlebar-height')},`,
    `    trafficLightX: ${tokenNumber(sources, 'light', '--delta-desktop-traffic-light-x')},`,
    `    trafficLightY: ${tokenNumber(sources, 'light', '--delta-desktop-traffic-light-y')},`,
    `    mandatoryOverlayZIndex: ${tokenNumber(sources, 'light', '--delta-layer-mandatory-overlay')},`,
    '  },',
    '} as const',
    '',
  ].join('\n')

  const tokenManifest = {
    schemaVersion: 1,
    layers: Object.fromEntries([...layers].sort(([left], [right]) => left.localeCompare(right))),
    primitive: primitiveValues,
    themes: { light: lightValues, dark: darkValues },
    platforms: sources.platform,
  }
  const manifest = `${JSON.stringify(tokenManifest, null, 2)}\n`
  const installerTokens = sources.component.tokens.filter(name => name.startsWith('--delta-installer-'))
  const nsisLines = [
    '; Generated by pnpm run design:generate; do not edit.',
    `!define DELTA_BRAND_PRIMARY_LIGHT ${hexToNsisArgb(sources.primitive.brand.primary.light)}`,
    `!define DELTA_BRAND_PRIMARY_DARK ${hexToNsisArgb(sources.primitive.brand.primary.dark)}`,
  ]
  const nativeLines = ['// Generated by pnpm run design:generate; do not edit.', '#pragma once', '']
  for (const theme of ['light', 'dark'] as const) {
    for (const tokenName of installerTokens.filter(name => name.includes('-color-'))) {
      const suffix = tokenName.replace('--delta-installer-', '').replaceAll('-', '_').toUpperCase()
      const color = normalizeColor(resolveThemeToken(sources, theme, tokenName))
      const argb = rgbaToArgb(color)
      const colorRef = rgbaToColorRef(color)
      nsisLines.push(`!define DELTA_INSTALLER_${theme.toUpperCase()}_${suffix}_ARGB ${argb}`)
      nsisLines.push(`!define DELTA_INSTALLER_${theme.toUpperCase()}_${suffix}_HEX "${color.hex}"`)
      nsisLines.push(`!define DELTA_INSTALLER_${theme.toUpperCase()}_${suffix}_COLORREF ${colorRef}`)
      nativeLines.push(`#define DELTA_INSTALLER_${theme.toUpperCase()}_${suffix}_ARGB ${argb}u`)
      nativeLines.push(`#define DELTA_INSTALLER_${theme.toUpperCase()}_${suffix}_COLORREF ${colorRef}u`)
    }
  }
  for (const tokenName of installerTokens.filter(name => !name.includes('-color-'))) {
    const suffix = tokenName.replace('--delta-installer-', '').replaceAll('-', '_').toUpperCase()
    const value = resolveThemeToken(sources, 'light', tokenName)
    const macroValue = tokenName.endsWith('-font-family') ? `"${value}"` : value.replace(/px$/i, '')
    nsisLines.push(`!define DELTA_INSTALLER_${suffix} ${macroValue}`)
    const nativeValue = tokenName.endsWith('-font-family')
      ? `L"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
      : value.replace(/px$/i, '')
    nativeLines.push(`#define DELTA_INSTALLER_${suffix} ${nativeValue}`)
  }
  const nsis = `${nsisLines.join('\n')}\n`
  const nativeHeader = `${nativeLines.join('\n')}\n`
  const iconData = `data:image/png;base64,${readFileSync(paths.brandLogo).toString('base64')}`
  const installerBrand = (theme: 'light' | 'dark'): string => {
    const brandWidth = tokenNumber(sources, theme, '--delta-installer-window-size')
    const brandHeight = tokenNumber(sources, theme, '--delta-installer-brand-height')
    const iconX = tokenNumber(sources, theme, '--delta-installer-brand-mark-x')
    const iconY = tokenNumber(sources, theme, '--delta-installer-brand-mark-y')
    const iconSize = tokenNumber(sources, theme, '--delta-installer-brand-mark-size')
    const textX = tokenNumber(sources, theme, '--delta-installer-brand-wordmark-x')
    const textY = tokenNumber(sources, theme, '--delta-installer-brand-wordmark-y')
    const fontSize = tokenNumber(sources, theme, '--delta-installer-brand-wordmark-font-size')
    const foreground = `#${normalizeColor(resolveThemeToken(sources, theme, '--delta-installer-color-text')).hex}`
    const fontFamily = xmlAttribute(resolveThemeToken(sources, theme, '--delta-installer-font-family'))
    const fontWeight = resolveThemeToken(sources, theme, '--delta-font-weight-semibold')
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${brandWidth}" height="${brandHeight}" viewBox="0 0 ${brandWidth} ${brandHeight}"><image href="${iconData}" x="${iconX}" y="${iconY}" width="${iconSize}" height="${iconSize}"/><text x="${textX}" y="${textY}" fill="${foreground}" font-family="${fontFamily}, sans-serif" font-size="${fontSize}" font-weight="${fontWeight}">Delta</text></svg>\n`
  }
  const sidebarWidth = tokenNumber(sources, 'light', '--delta-installer-sidebar-width')
  const sidebarHeight = tokenNumber(sources, 'light', '--delta-installer-sidebar-height')
  const sidebarBackground = `#${normalizeColor(resolveThemeToken(sources, 'light', '--delta-alias-bg-base')).hex}`
  const sidebarCard = `#${normalizeColor(resolveThemeToken(sources, 'light', '--delta-alias-bg-layer-1')).hex}`
  const sidebarCardX = tokenNumber(sources, 'light', '--delta-installer-sidebar-card-x')
  const sidebarCardY = tokenNumber(sources, 'light', '--delta-installer-sidebar-card-y')
  const sidebarCardSize = tokenNumber(sources, 'light', '--delta-installer-sidebar-card-size')
  const sidebarMarkX = tokenNumber(sources, 'light', '--delta-installer-sidebar-mark-x')
  const sidebarMarkY = tokenNumber(sources, 'light', '--delta-installer-sidebar-mark-y')
  const sidebarMarkSize = tokenNumber(sources, 'light', '--delta-installer-sidebar-mark-size')
  const sidebarRadius = tokenNumber(sources, 'light', '--delta-radius-sm')
  const uninstallerSidebar = `<svg xmlns="http://www.w3.org/2000/svg" width="${sidebarWidth}" height="${sidebarHeight}" viewBox="0 0 ${sidebarWidth} ${sidebarHeight}"><rect width="100%" height="100%" fill="${sidebarBackground}"/><rect x="${sidebarCardX}" y="${sidebarCardY}" width="${sidebarCardSize}" height="${sidebarCardSize}" rx="${sidebarRadius}" fill="${sidebarCard}"/><image href="${iconData}" x="${sidebarMarkX}" y="${sidebarMarkY}" width="${sidebarMarkSize}" height="${sidebarMarkSize}"/></svg>\n`

  return {
    [paths.css]: css,
    [paths.customMedia]: customMedia,
    [paths.types]: types,
    [paths.tokenValues]: tokenValues,
    [paths.desktop]: desktop,
    [paths.manifest]: manifest,
    [paths.nsis]: nsis,
    [paths.nativeHeader]: nativeHeader,
    [paths.installerBrand]: installerBrand('light'),
    [paths.installerBrandDark]: installerBrand('dark'),
    [paths.uninstallerSidebar]: uninstallerSidebar,
  }
}

function tokenNumber(sources: Sources, theme: 'light' | 'dark', name: string): number {
  const value = resolveThemeToken(sources, theme, name)
  ensure(/^-?\d+(?:\.\d+)?(?:px)?$/i.test(value), `Design token ${name} must resolve to a numeric CSS value.`)
  return Number(value.replace(/px$/i, ''))
}

function xmlAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function rasterizeInstallerBrand(isCheckMode: boolean): void {
  execFileSync(process.execPath, [join(root, 'apps/desktop/scripts/rasterize-installer-brand.mjs'), isCheckMode ? '--check' : '--generate'], {
    cwd: root,
    stdio: 'inherit',
  })
}

function rasterizeBrandAssets(isCheckMode: boolean): void {
  execFileSync(process.execPath, [join(root, 'scripts/rasterize-brand-assets.mjs'), isCheckMode ? '--check' : '--generate'], {
    cwd: root,
    stdio: 'inherit',
  })
}

function hexToNsisArgb(color: string): string {
  return `0xFF${color.slice(1).toUpperCase()}`
}

interface RgbaColor { red: number; green: number; blue: number; alpha: number; hex: string }

function resolveThemeToken(sources: Sources, theme: 'light' | 'dark', name: string, seen = new Set<string>()): string {
  ensure(!seen.has(name), `Theme token resolution cycle includes ${name}.`)
  seen.add(name)
  let value = sources.primitive.tokens[name] ?? sources.primitive.colors[name]
  if (value === undefined && name === '--delta-color-brand-primary') value = sources.primitive.brand.primary[theme]
  if (value === undefined) value = (theme === 'light' ? sources.light.tokens : sources.dark.tokens)[name]
  if (value === undefined) value = sources.platform.darwin[theme][name]
  ensure(value !== undefined, `Cannot resolve ${theme} installer token ${name}.`)
  if (value === '{brand.primary}') return sources.primitive.brand.primary[theme]
  const braceReference = /^\{(--delta-[a-z0-9-]+)\}$/.exec(value)
  if (braceReference !== null) return resolveThemeToken(sources, theme, requireValue(braceReference[1]), seen)
  const variableReference = /^var\(\s*(--delta-[a-z0-9-]+)\s*\)$/.exec(value)
  if (variableReference !== null) return resolveThemeToken(sources, theme, requireValue(variableReference[1]), seen)
  return value
}

function normalizeColor(value: string): RgbaColor {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim())
  if (hex !== null) {
    const hexDigits = requireValue(hex[1])
    const digits = hexDigits.length === 3 ? hexDigits.split('').map(digit => `${digit}${digit}`).join('') : hexDigits
    return {
      red: parseInt(digits.slice(0, 2), 16),
      green: parseInt(digits.slice(2, 4), 16),
      blue: parseInt(digits.slice(4, 6), 16),
      alpha: 255,
      hex: digits.toUpperCase(),
    }
  }
  const rgb = new RegExp(
    String.raw`^rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?%?))?\s*\)$`,
    'i',
  ).exec(value.trim())
  ensure(rgb !== null, `Installer color ${value} must resolve to a supported hex or rgb color.`)
  const [red, green, blue] = rgb.slice(1, 4).map(channel => Math.min(255, Math.max(0, Math.round(Number(channel)))))
  const alphaText = rgb[4] ?? '1'
  const alpha = alphaText.endsWith('%') ? Math.round(Number(alphaText.slice(0, -1)) * 2.55) : Math.round(Number(alphaText) * 255)
  const channels = [requireValue(red), requireValue(green), requireValue(blue)]
  return { red: requireValue(channels[0]), green: requireValue(channels[1]), blue: requireValue(channels[2]), alpha: Math.min(255, Math.max(0, alpha)), hex: channels.map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase() }
}

function rgbaToArgb(color: RgbaColor): string {
  return `0x${color.alpha.toString(16).padStart(2, '0')}${color.hex}`.toUpperCase()
}

function rgbaToColorRef(color: RgbaColor): string {
  return `0x${color.blue.toString(16).padStart(2, '0')}${color.green.toString(16).padStart(2, '0')}${color.red.toString(16).padStart(2, '0')}`.toUpperCase()
}

function updateFiles(outputs: Record<string, string>, isCheck: boolean): string[] {
  const stale: string[] = []
  for (const [path, contents] of Object.entries(outputs)) {
    mkdirSync(dirname(path), { recursive: true })
    let previous = ''
    try { previous = readFileSync(path, 'utf8') } catch (missingOutput) { void missingOutput /* The generator creates missing outputs. */ }
    if (previous === contents) continue
    stale.push(path)
    if (!isCheck) {
      writeFileSync(path, contents, 'utf8')
    }
  }
  return stale
}

function run(): void {
  const command = process.argv[2]
  ensure(command === 'generate' || command === 'verify' || command === 'audit', 'Usage: design-system-cli.ts <generate|verify|audit>.')
  const sources = loadSources()
  if (command === 'generate') rasterizeBrandAssets(false)
  else rasterizeBrandAssets(true)
  const definitions = namesByLayer(sources)
  validateSources(sources)
  const layers = namesWithPlatform(sources, definitions)
  const outputs = generateOutputs(sources, layers)
  const stale = updateFiles(outputs, command === 'verify')
  if (command === 'generate') {
    rasterizeInstallerBrand(false)
    console.log(`design:generate: wrote ${String(stale.length)} generated design file(s).`)
    return
  }
  ensure(stale.length === 0, `Generated design files are stale: ${stale.map(path => path.replace(`${root}/`, '')).join(', ')}. Run pnpm run design:generate.`)
  rasterizeInstallerBrand(true)
  if (command === 'verify') {
    const audit = auditDesignSystem(root, sources, paths.audit, true)
    const counts = audit.current.counts
    ensure(counts.unauthorizedDesignLiterals === 0,
      `Design audit found ${String(counts.unauthorizedDesignLiterals)} unauthorized design literals. See packages/client/ui-theme/generated/design-audit.json.`)
    ensure(counts.invalidTokenReferences === 0 && counts.unresolvedVariableReferences === 0
      && counts.tokenCycles === 0 && counts.duplicateSemanticDefinitions === 0,
    `Design audit found ${String(counts.invalidTokenReferences)} invalid token references, ${String(counts.unresolvedVariableReferences)} unresolved variable references, ${String(counts.tokenCycles)} token cycles, and ${String(counts.duplicateSemanticDefinitions)} duplicate semantic definitions. See packages/client/ui-theme/generated/design-audit.json.`)
    console.log(`design:verify: ${String(layers.size)} semantic and component tokens pass validation.`)
    return
  }
  const audit = auditDesignSystem(root, sources, paths.audit)
  console.log(`design:audit: scanned ${String(audit.current.counts.sourceFilesScanned)} files; found ${String(audit.current.counts.unauthorizedDesignLiterals)} unauthorized design literals.`)
  ensure(audit.current.counts.unauthorizedDesignLiterals === 0,
    'Design audit failed. See packages/client/ui-theme/generated/design-audit.json.')
}

run()
