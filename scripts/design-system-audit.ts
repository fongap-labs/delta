import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import * as ts from 'typescript'
import { JSDOM, VirtualConsole } from 'jsdom'
import { load as loadYaml } from 'js-yaml'
import { requireValue } from './design-system-utils.ts'

const SOURCE_ROOTS = ['packages/client/', 'packages/bundle/', 'apps/desktop/', 'apps/web/']
const SOURCE_EXTENSIONS = new Set(['.css', '.scss', '.less', '.ts', '.tsx', '.js', '.jsx', '.html', '.htm', '.svg', '.json', '.yaml', '.yml', '.nsh', '.cpp', '.h', '.hpp'])
const SKIP_SEGMENTS = new Set(['node_modules', 'vendor', 'lib', 'dist', 'coverage', 'generated', 'snapshots', 'expected'])
const GENERATED_FILES = new Set([
  'packages/client/ui-theme/src/styles/design-platform.css',
  'packages/client/ui-theme/src/generated/design-tokens.ts',
  'packages/client/ui-theme/generated/tokens.json',
  'packages/client/ui-theme/generated/design-audit.json',
  'apps/desktop/installer/design-tokens.nsh',
  'apps/desktop/installer/design-tokens.h',
  'apps/desktop/resources/icon.svg',
  'apps/desktop/resources/icon-windows.svg',
  'apps/desktop/resources/icon-macos.svg',
  'apps/desktop/installer/assets/brand.svg',
  'apps/desktop/installer/assets/brand-dark.svg',
  'apps/desktop/installer/assets/uninstaller-sidebar.svg',
])
const TOKEN_SOURCE_FILES = new Set([
  'packages/client/ui-theme/tokens/primitive.json',
  'packages/client/ui-theme/tokens/semantic.json',
  'packages/client/ui-theme/tokens/component.json',
  'packages/client/ui-theme/tokens/platform/platform.json',
  'packages/client/ui-theme/themes/light.json',
  'packages/client/ui-theme/themes/dark.json',
])
const CSS_EXTENSIONS = new Set(['.css', '.scss', '.less'])
const SCRIPT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx'])
const ALLOWED_KEYWORDS = new Set(['0', '0px', '0rem', '0em', '0%', '0ms', '0s', '0deg', 'auto', 'inherit', 'initial', 'unset', 'revert', 'revert-layer', 'none', 'normal', 'currentcolor', 'transparent', '100%', '100vw', '100vh', '100dvw', '100dvh', '-100vw', '-100vh', '-100dvw', '-100dvh', 'min-content', 'max-content', 'fit-content', 'max-content', 'content', 'border-box', 'content-box', 'thin', 'medium', 'thick'])
const COMMON_NAMED_COLORS = new Set(['black', 'white', 'red', 'green', 'blue', 'gray', 'grey', 'silver', 'maroon', 'purple', 'fuchsia', 'lime', 'olive', 'yellow', 'navy', 'teal', 'aqua', 'orange', 'pink', 'gold', 'brown', 'coral', 'indigo', 'violet', 'tomato', 'salmon', 'crimson'])
const VISUAL_PROPERTIES = new Set([
  'color', 'background', 'background-color', 'border-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'outline-color', 'text-decoration-color', 'text-emphasis-color', 'fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'caret-color',
  'fill-opacity', 'stroke-opacity', 'stop-opacity', 'global-alpha',
  'accent-color', 'box-shadow', 'text-shadow', 'outline', 'outline-width', 'outline-offset', 'border', 'border-width', 'border-top-width',
  'border-right-width', 'border-bottom-width', 'border-left-width', 'border-radius', 'border-top-left-radius', 'border-top-right-radius',
  'border-bottom-left-radius', 'border-bottom-right-radius', 'font', 'font-family', 'font-size', 'font-weight', 'font-stretch', 'line-height',
  'letter-spacing', 'word-spacing', 'gap', 'row-gap', 'column-gap', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'width', 'min-width', 'max-width', 'height', 'min-height',
  'max-height', 'inline-size', 'min-inline-size', 'max-inline-size', 'block-size', 'min-block-size', 'max-block-size', 'top', 'right', 'bottom',
  'left', 'inset', 'inset-block', 'inset-inline', 'transform', 'filter', 'backdrop-filter', 'opacity', 'transition', 'transition-duration',
  'transition-delay', 'transition-timing-function', 'animation', 'animation-duration', 'animation-delay', 'animation-timing-function',
  'z-index', 'outline-style', 'object-position', 'text-underline-offset', 'text-indent', 'background-size', 'background-position',
  'stroke-width', 'shadow-blur', 'shadow-color', 'global-alpha',
])
const COLOR_PROPERTIES = new RegExp(
  String.raw`(?:^|-)color$|^(?:color|background|border|outline|fill|stroke|stop-color|`
    + String.raw`flood-color|lighting-color|caret-color|accent-color|box-shadow|text-shadow)$`,
)
const MEASUREMENT = new RegExp(
  String.raw`(?<![\w.-])(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem|em|ex|ch|ic|lh|rlh|vw|vh|vmin|vmax|`
    + String.raw`svw|svh|lvw|lvh|dvw|dvh|pt|pc|in|cm|mm|q|ms|s|deg|rad|turn|%)(?![\w.-])`,
  'gi',
)
const COLOR_LITERAL = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|color-mix)\s*\(|\b(?:oklab|oklch|lab|lch|color)\s*\(/i
const TOKEN_REFERENCE = /var\(\s*(--(?:delta|dsh|dsw|dsl|ds)-[a-z0-9-]+)/gi
const DIRECT_TOKEN_DEFINITION = /(--(?:delta|dsh|dsw|dsl|ds)-[a-z0-9_-]+)\s*:/gi
const SET_PROPERTY_TOKEN_DEFINITION = /\.setProperty\(\s*['"](--(?:delta|dsh|dsw|dsl|ds)-[a-z0-9-]+)/gi
const DESIGN_VARIABLE_HINT = new RegExp(
  'color|bg|background|text|font|size|space|gap|margin|padding|radius|border|shadow|'
    + 'opacity|layer|width|height|motion|duration|easing|blur',
  'i',
)
const GEOMETRY_PROPERTY = new RegExp(
  String.raw`^(?:width|min-width|max-width|height|min-height|max-height|inline-size|min-inline-size|`
    + String.raw`max-inline-size|block-size|min-block-size|max-block-size|inset|inset-block|inset-inline|top|right|bottom|`
    + String.raw`left|transform|object-position|background-position|background-size|stroke-width)$`,
  'i',
)
const SCALAR_DESIGN_PROPERTY = new RegExp(
  String.raw`^(?:font-weight|font-family|font-size|line-height|letter-spacing|word-spacing|z-index|opacity|animation-iteration-count)$`,
  'i',
)
const RAW_DIMENSION_PROPERTY = new RegExp(
  String.raw`^(?:width|height|min-width|max-width|min-height|max-height|inline-size|block-size|gap|row-gap|column-gap|`
    + String.raw`margin(?:-.+)?|padding(?:-.+)?|border-radius|border(?:-.+)?-width|inset|top|right|bottom|left)$`,
  'i',
)
const RUNTIME_GEOMETRY_PROPERTY = new RegExp(
  String.raw`^(?:width|height|min-width|max-width|min-height|max-height|top|right|bottom|left|`
    + String.raw`inset|grid-column|grid-row|z-index|order)$`,
)
const DESIGN_NAME_HINT = new RegExp(
  'color|fill|stroke|background|foreground|primary|accent|border|text|surface|brand|'
    + 'hover|active|disabled|error|warning|success',
  'i',
)
const DELTA_DESIGN_TOKEN_PREFIX = new RegExp(
  String.raw`^--delta-(?:static|space|font-size|font-weight|font-family-(?!user-)|line-height|radius|layer|shadow|elevation|`
    + String.raw`motion|transition-duration|color|specific|installer)-`,
  'i',
)
const LEGACY_TOKEN = /--(?:dsw|dsh|dsl|ds)-[a-z0-9-]+/gi
const LEGACY_BRAND_TOKEN = /--delta-static-deepseek-[a-z0-9-]+/gi
let measurementUsageCounts = new Map<string, number>()

export interface DesignAuditFinding {
  file: string
  line: number
  property: string
  value: string
  category: string
}

interface AuditCounts {
  tokenDefinitions: number
  primitiveTokenDefinitions: number
  semanticTokenDefinitions: number
  componentTokenDefinitions: number
  duplicateSemanticDefinitions: number
  invalidTokenReferences: number
  unresolvedVariableReferences: number
  tokenCycles: number
  unusedTokens: number
  legacyDesignTokens: number
  deepSeekDesignTokens: number
  unauthorizedDesignLiterals: number
  sourceFilesScanned: number
  visualSourceFilesAudited: number
  independentDesignExports: number
  independentColorPaletteFiles: number
}

interface DesignAuditReport {
  schemaVersion: 1
  baseline: { revision: string; counts: AuditCounts }
  current: { counts: AuditCounts; findings: DesignAuditFinding[]; byCategory: Record<string, number> }
  methodology: { scopeRoots: string[]; parsers: string[]; localColorPaletteRule: string }
  exclusions: { generatedArtifacts: string[]; tokenSources: string[]; structuralValues: string[] }
}

interface AuditSources {
  primitive: {
    brand: { primary: { light: string; dark: string } }
    tokens: Record<string, string>
    colors: Record<string, string>
  }
  semantic: { tokens: string[] }
  component: { tokens: string[] }
  light: { tokens: Record<string, string> }
  dark: { tokens: Record<string, string> }
  platform: { darwin: { light: Record<string, string>; dark: Record<string, string> } }
}

function runGit(root: string, args: string[], encoding: 'utf8' | 'buffer' = 'utf8', input?: Buffer): string | Buffer {
  return execFileSync('git', args, { cwd: root, encoding, input, maxBuffer: 256 * 1024 * 1024 })
}

function normalizeRepoPath(path: string): string {
  return path.replaceAll('\\', '/')
}

function sourceFiles(root: string, revision?: string): string[] {
  const args = revision === undefined
    ? ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...SOURCE_ROOTS]
    : ['ls-tree', '-rz', '--name-only', revision, '--', ...SOURCE_ROOTS]
  const raw = runGit(root, args) as string
  const paths = raw.split('\0').filter(Boolean).map(normalizeRepoPath)
  const filtered = paths.filter((path) => {
    if (revision === undefined && !existsSync(join(root, path))) return false
    if (GENERATED_FILES.has(path)) return false
    const segments = path.split('/')
    if (segments.some(segment => SKIP_SEGMENTS.has(segment))) return false
    if (segments.some(segment => segment.startsWith('.'))) return false
    return SOURCE_EXTENSIONS.has(extname(path).toLowerCase())
  })
  const requiredRoots = SOURCE_ROOTS.filter(sourceRoot => filtered.some(path => path.startsWith(sourceRoot)))
  if (filtered.length < 200 || requiredRoots.length !== SOURCE_ROOTS.length || !filtered.some(path => CSS_EXTENSIONS.has(extname(path)))) {
    throw new Error(`Design audit corpus is too small or narrowed: ${filtered.length} files across ${requiredRoots.length} source roots.`)
  }
  return filtered.sort()
}

function contentFor(root: string, file: string, revision?: string, blobs?: Map<string, string>): string {
  if (revision === undefined) return readFileSync(join(root, file), 'utf8')
  const content = blobs?.get(file)
  if (content === undefined) throw new Error(`Missing baseline blob for ${file} at ${revision}.`)
  return content
}

function baselineBlobs(root: string, revision: string, files: string[]): Map<string, string> {
  const listing = runGit(root, ['ls-tree', '-rz', '--full-tree', revision, '--', ...SOURCE_ROOTS]) as string
  const entries = listing.split('\0').filter(Boolean).flatMap((entry) => {
    const [metadata, path] = entry.split('\t', 2)
    if (path === undefined) return []
    const [, type, oid] = requireValue(metadata).split(/\s+/)
    return type === 'blob' && files.includes(normalizeRepoPath(path)) ? [[normalizeRepoPath(path), requireValue(oid)] as const] : []
  })
  const input = Buffer.from(`${entries.map(([, oid]) => oid).join('\n')}\n`)
  const output = runGit(root, ['cat-file', '--batch'], 'buffer', input) as Buffer
  const blobs = new Map<string, string>()
  let offset = 0
  for (const [path, oid] of entries) {
    const headerEnd = output.indexOf(0x0a, offset)
    if (headerEnd < 0) throw new Error(`Missing git blob header for ${path}.`)
    const header = output.toString('utf8', offset, headerEnd)
    const [actualOid, kind, sizeText] = header.split(' ')
    if (actualOid !== oid || kind !== 'blob') throw new Error(`Invalid git blob header for ${path}.`)
    const size = Number(sizeText)
    const bodyStart = headerEnd + 1
    const bodyEnd = bodyStart + size
    blobs.set(path, output.toString('utf8', bodyStart, bodyEnd))
    offset = bodyEnd + 1
  }
  return blobs
}

function lineAt(source: string, offset: number): number {
  return source.slice(0, Math.max(0, offset)).split('\n').length
}

function cssDeclarations(source: string, file: string): DesignAuditFinding[] {
  const findings: DesignAuditFinding[] = []
  const virtualConsole = new VirtualConsole()
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { virtualConsole })
  const style = dom.window.document.createElement('style')
  style.textContent = source
  dom.window.document.head.append(style)
  const sheet = style.sheet
  if (sheet === null) {
    dom.window.close()
    throw new Error(`CSS parser produced no stylesheet for ${file}.`)
  }

  const cursor = { offset: 0 }
  const visit = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      const nestedRules = 'cssRules' in rule ? (rule as CSSGroupingRule).cssRules : undefined
      if (nestedRules !== undefined) {
        if (rule instanceof dom.window.CSSMediaRule) {
          const condition = (rule as CSSMediaRule).conditionText
          const mediaMatch = /(?:min|max)-width\s*:\s*([^,)]+)/i.exec(condition)
          if (mediaMatch !== null) {
            const offset = source.indexOf(condition, cursor.offset)
            findings.push({ file, line: lineAt(source, offset < 0 ? 0 : offset), property: 'media-width', value: requireValue(mediaMatch[1]).trim(), category: 'breakpoint' })
          }
        }
        visit(nestedRules)
      }
      if (!('style' in rule) || !('selectorText' in rule)) continue
      const styleRule = rule as CSSStyleRule
      const selectorIndex = source.indexOf(styleRule.selectorText, cursor.offset)
      const open = selectorIndex < 0 ? -1 : source.indexOf('{', selectorIndex + styleRule.selectorText.length)
      const close = open < 0 ? -1 : matchingBrace(source, open)
      const block = open < 0 || close < 0 ? '' : source.slice(open + 1, close)
      for (const declaration of parseDeclarationBlock(block)) {
        const { property, value, offset } = declaration
        if (!isVisualProperty(property) && !(property.startsWith('--') && looksLikeDesignVariable(property, value))) continue
        if (styleRule.style.getPropertyValue(property) === '' && !property.startsWith('--')) continue
        const propertyOffset = open < 0 ? selectorIndex : open + 1 + offset
        findings.push(...classifyDesignValue(file, lineAt(source, propertyOffset < 0 ? 0 : propertyOffset), property, value))
      }
      if (selectorIndex >= 0 && close >= 0) cursor.offset = close + 1
    }
  }
  visit(sheet.cssRules)
  dom.window.close()

  return findings
}

function markupDeclarations(source: string, file: string): DesignAuditFinding[] {
  const findings: DesignAuditFinding[] = []
  const virtualConsole = new VirtualConsole()
  const htmlDom = new JSDOM(source, { virtualConsole })
  let styleCursor = 0
  for (const styleElement of Array.from(htmlDom.window.document.querySelectorAll('style'))) {
    const styleSource = styleElement.textContent ?? ''
    const tagOffset = source.indexOf('<style', styleCursor)
    const styleOffset = tagOffset < 0 ? 0 : source.indexOf('>', tagOffset) + 1
    const baseLine = lineAt(source, styleOffset)
    findings.push(...cssDeclarations(styleSource, file).map(finding => ({ ...finding, line: finding.line + baseLine - 1 })))
    const closeOffset = source.indexOf('</style', styleOffset)
    styleCursor = closeOffset < 0 ? source.length : closeOffset + 8
  }
  const attributeCursors = new Map<string, number>()
  for (const element of Array.from(htmlDom.window.document.querySelectorAll('[style], [fill], [stroke], [stop-color], [flood-color], [lighting-color], [color], [fill-opacity], [stroke-opacity], [stop-opacity]'))) {
    for (const attribute of ['style', 'fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color', 'fill-opacity', 'stroke-opacity', 'stop-opacity']) {
      const value = element.getAttribute(attribute)
      if (value === null) continue
      if (attribute === 'style') {
        const inline = element as HTMLElement
        const line = sourceLineForAttribute(source, attribute, attributeCursors)
        for (const declaration of parseDeclarationBlock(value)) {
          if (!isVisualProperty(declaration.property)) continue
          if (inline.style.getPropertyValue(declaration.property) !== '') {
            findings.push(...classifyDesignValue(file, line, declaration.property, declaration.value))
          }
        }
      } else if (['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color'].includes(attribute)) {
        findings.push(...classifyDesignValue(file, sourceLineForAttribute(source, attribute, attributeCursors), attribute, value))
      }
    }
  }
  htmlDom.window.close()
  return findings
}

function parseDeclarationBlock(block: string): Array<{ property: string; value: string; offset: number }> {
  const declarations: Array<{ property: string; value: string; offset: number }> = []
  let start = 0
  let depth = 0
  let quote = ''
  let isInComment = false
  const consume = (end: number): void => {
    const chunk = block.slice(start, end)
    let colon = -1
    let nested = 0
    let string = ''
    for (let index = 0; index < chunk.length; index++) {
      const char = requireValue(chunk[index])
      if (string !== '') {
        if (char === '\\') { index++; continue }
        if (char === string) string = ''
        continue
      }
      if (char === '"' || char === "'") { string = char; continue }
      if (char === '(' || char === '[') nested++
      else if (char === ')' || char === ']') nested--
      else if (char === ':' && nested === 0) { colon = index; break }
    }
    if (colon < 0) return
    const rawProperty = chunk.slice(0, colon).trim()
    const property = rawProperty.toLowerCase()
    if (!/^(?:--[a-z0-9_-]+|-?[a-z][a-z0-9-]*)$/i.test(property)) return
    const value = chunk.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim()
    declarations.push({ property, value, offset: start + chunk.indexOf(rawProperty) })
  }
  for (let index = 0; index < block.length; index++) {
    const char = requireValue(block[index])
    const next = block[index + 1]
    if (isInComment) {
      if (char === '*' && next === '/') { isInComment = false; index++ }
      continue
    }
    if (quote !== '') {
      if (char === '\\') { index++; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '/' && next === '*') { isInComment = true; index++; continue }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue }
    if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') depth--
    else if (char === ';' && depth === 0) { consume(index); start = index + 1 }
  }
  consume(block.length)
  return declarations
}

function looksLikeDesignVariable(property: string, value: string): boolean {
  return DESIGN_VARIABLE_HINT.test(property)
    && (COLOR_LITERAL.test(value) || hasMeasurement(value) || /^-?\d+(?:\.\d+)?(?:\s|$)/.test(value.trim()))
}

function hasMeasurement(value: string): boolean {
  MEASUREMENT.lastIndex = 0
  return MEASUREMENT.test(value)
}

function measurementUsage(root: string, files: string[], revision?: string, blobs?: Map<string, string>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const file of files) {
    if (isTestOnlyPath(file) || TOKEN_SOURCE_FILES.has(file) || GENERATED_FILES.has(file)) continue
    const extension = extname(file).toLowerCase()
    if (!CSS_EXTENSIONS.has(extension) && !SCRIPT_EXTENSIONS.has(extension) && !['.html', '.htm', '.svg'].includes(extension)) continue
    const source = contentFor(root, file, revision, blobs).replace(/\/\*[\s\S]*?\*\//g, '')
    MEASUREMENT.lastIndex = 0
    for (const match of source.matchAll(MEASUREMENT)) {
      const value = requireValue(match[0]).toLowerCase()
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
  }
  return counts
}

function matchingBrace(source: string, open: number): number {
  let depth = 0
  let quote = ''
  let isInComment = false
  for (let index = open; index < source.length; index++) {
    const char = requireValue(source[index])
    const next = source[index + 1]
    if (isInComment) {
      if (char === '*' && next === '/') { isInComment = false; index++ }
      continue
    }
    if (quote !== '') {
      if (char === '\\') { index++; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '/' && next === '*') { isInComment = true; index++; continue }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue }
    if (char === '{') depth++
    if (char === '}' && --depth === 0) return index
  }
  return -1
}

function sourceLineForAttribute(source: string, attribute: string, cursors: Map<string, number>): number {
  const cursor = cursors.get(attribute) ?? 0
  const pattern = new RegExp(`<[^>]*\\b${attribute}\\s*=`, 'ig')
  pattern.lastIndex = cursor
  const match = pattern.exec(source)
  if (match === null) return 1
  cursors.set(attribute, pattern.lastIndex)
  return lineAt(source, match.index)
}

function isVisualProperty(property: string): boolean {
  return VISUAL_PROPERTIES.has(property) || COLOR_PROPERTIES.test(property)
}

function classifyDesignValue(file: string, line: number, property: string, value: string): DesignAuditFinding[] {
  const findings: DesignAuditFinding[] = []
  const normalized = value.trim().toLowerCase()
  if (normalized === '' || ALLOWED_KEYWORDS.has(normalized)) return findings
  if (property === 'transition-duration' && normalized === '0.01ms') return findings

  if (/^(?:opacity|fill-opacity|stroke-opacity|stop-opacity|global-alpha)$/.test(property)
    && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)
    && normalized !== '0' && normalized !== '1') {
    findings.push({ file, line, property, value: value.trim(), category: 'opacity' })
  }

  const isColor = COLOR_PROPERTIES.test(property) || property === 'background'
  if (isColor) {
    const rawNsisColor = file.toLowerCase().endsWith('.nsh') && /^(?:0x)?[\da-f]{6,8}$/i.test(value.trim())
    const withoutTokenReferences = value.replace(/var\(\s*--[a-z0-9-]+(?:\s*,[^)]*)?\)/gi, '')
    if (COLOR_LITERAL.test(value) || rawNsisColor || [...COMMON_NAMED_COLORS].some(color => new RegExp(`\\b${color}\\b`, 'i').test(withoutTokenReferences))) {
      findings.push({ file, line, property, value, category: 'color' })
    }
    const fallback = /var\(\s*--[a-z0-9-]+\s*,\s*([^)]*)\)/gi
    for (const match of value.matchAll(fallback)) {
      const fallbackValue = match[1]?.trim() ?? ''
      if (!ALLOWED_KEYWORDS.has(fallbackValue.toLowerCase())
        && (COLOR_LITERAL.test(fallbackValue) || [...COMMON_NAMED_COLORS].some(color => color !== 'transparent' && new RegExp(`\\b${color}\\b`, 'i').test(fallbackValue)))) {
        findings.push({ file, line, property, value: fallbackValue, category: 'css-fallback' })
      }
    }
    if (!/^(?:background|border|outline|box-shadow|text-shadow)$/.test(property)) return findings
  }

  MEASUREMENT.lastIndex = 0
  const units = [...value.matchAll(MEASUREMENT)].map(match => match[0])
  if (units.length > 0) {
    const geometryProperty = GEOMETRY_PROPERTY.test(property)
    const relevantUnits = geometryProperty
      ? units.filter(unit => !unit.endsWith('%') && !/(?:vw|vh|vmin|vmax|dvw|dvh|svw|svh|lvw|lvh)$/i.test(unit) && (measurementUsageCounts.get(unit.toLowerCase()) ?? 0) > 1)
      : property === 'background' || property.startsWith('background-') || /color-mix\(/i.test(value)
        ? units.filter(unit => !unit.endsWith('%'))
        : units
    if (relevantUnits.length === 0) return findings
    const category = visualCategory(property)
    for (const unit of relevantUnits) {
      if (/^(?:0(?:\.0+)?)(?:px|rem|em|%|ms|s)$/i.test(unit)) continue
      if (/^1(?:em|lh|ch)$/i.test(unit)) continue
      if (unit === '100%') continue
      findings.push({ file, line, property, value: value.trim(), category })
      break
    }
    return findings
  }

  if (SCALAR_DESIGN_PROPERTY.test(property)
    && (/^-?\d+(?:\.\d+)?$/.test(normalized) || property === 'font-family')) {
    if (!(property === 'opacity' && ['0', '1'].includes(normalized)) && !(property === 'font-family' && /\bvar\(/i.test(value))) {
      findings.push({ file, line, property, value: value.trim(), category: visualCategory(property) })
    }
  } else if (RAW_DIMENSION_PROPERTY.test(property)
    && /^-?\d+(?:\.\d+)?$/.test(normalized) && normalized !== '0') {
    findings.push({ file, line, property, value: value.trim(), category: visualCategory(property) })
  }
  return findings
}

function visualCategory(property: string): string {
  if (/font|line-height|letter-spacing|word-spacing|text-indent/i.test(property)) return 'typography'
  if (/radius|border-width|outline-width/i.test(property)) return 'shape'
  if (/shadow|filter/i.test(property)) return 'elevation'
  if (/animation|transition|transform/i.test(property)) return 'motion'
  if (/opacity/i.test(property)) return 'opacity'
  if (/z-index/i.test(property)) return 'layer'
  if (/width|height|inset|top|right|bottom|left|position|object-position/i.test(property)) return 'component-scale'
  return 'spacing'
}

function propertyName(name: ts.PropertyName | undefined): string | undefined {
  if (name === undefined) return undefined
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text
  if (ts.isComputedPropertyName(name) && ts.isStringLiteral(name.expression)) return name.expression.text
  return undefined
}

function sourceLine(node: ts.Node): number {
  return node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
}

function expressionLiterals(expression: ts.Expression): Array<{ value: string; line: number }> {
  const output: Array<{ value: string; line: number }> = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      output.push({ value: node.text, line: sourceLine(node) })
    } else if (ts.isNumericLiteral(node)) {
      output.push({ value: node.text, line: sourceLine(node) })
    }
    else if (ts.isTemplateExpression(node)) {
      const line = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
      output.push({ value: node.head.text, line })
      for (const span of node.templateSpans) {
        output.push({ value: span.literal.text, line: sourceLine(span.literal) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(expression)
  return output
}

function scriptDeclarations(source: string, file: string): DesignAuditFinding[] {
  const kind = extname(file).toLowerCase() === '.tsx' || extname(file).toLowerCase() === '.jsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind)
  const findings: DesignAuditFinding[] = []
  const inspected = new Set<ts.PropertyAssignment>()
  const inspectedStyleObjects = new Set<ts.ObjectLiteralExpression>()

  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && node.name.getText(sourceFile) === 'style' && node.initializer !== undefined && ts.isJsxExpression(node.initializer) && node.initializer.expression !== undefined) {
      inspectStyleExpression(node.initializer.expression)
    }
    if (ts.isJsxAttribute(node) && ['fill', 'stroke', 'color', 'strokeWidth', 'stopColor', 'floodColor', 'lightingColor', 'fillOpacity', 'strokeOpacity', 'stopOpacity'].includes(node.name.getText(sourceFile)) && node.initializer !== undefined) {
      const property = node.name.getText(sourceFile).replace(/[A-Z]/g, match => `-${match.toLowerCase()}`).toLowerCase()
      const expression = ts.isStringLiteral(node.initializer)
        ? node.initializer
        : ts.isJsxExpression(node.initializer)
          ? node.initializer.expression
          : undefined
      if (expression !== undefined) {
        for (const literal of expressionLiterals(expression)) {
          findings.push(...classifyDesignValue(file, literal.line, property, literal.value))
        }
      }
    }
    if (ts.isPropertyAssignment(node)) {
      const name = propertyName(node.name)
      if (name !== undefined && isVisualProperty(name.replace(/[A-Z]/g, match => `-${match.toLowerCase()}`).toLowerCase())) {
        if (node.parent !== undefined && ts.isObjectLiteralExpression(node.parent) && isStyleObject(node.parent)) {
          inspectStyleExpression(node.parent)
        }
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'setAttribute') {
      const [attribute, styleValue] = node.arguments
      if (attribute !== undefined && styleValue !== undefined
        && ts.isStringLiteral(attribute) && attribute.text.toLowerCase() === 'style') {
        inspectDynamicStyle(styleValue)
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'cssText') {
      inspectDynamicStyle(node.right)
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
      const property = inferCanvasProperty(node.left.name.text)
      if (property !== undefined) {
        for (const literal of expressionLiterals(node.right)) {
          findings.push(...classifyDesignValue(file, literal.line, property, literal.value))
        }
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'setProperty' && node.arguments.length >= 2) {
      const property = node.arguments[0]
      if (property !== undefined && ts.isStringLiteral(property) && isVisualProperty(property.text)) {
        for (const literal of expressionLiterals(requireValue(node.arguments[1]))) {
          findings.push(...classifyDesignValue(file, literal.line, property.text, literal.value))
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  const inspectStyleExpression = (expression: ts.Expression): void => {
    if (!ts.isObjectLiteralExpression(expression)) {
      inspectDynamicStyle(expression)
      return
    }
    if (inspectedStyleObjects.has(expression)) return
    inspectedStyleObjects.add(expression)
    for (const property of expression.properties) if (ts.isPropertyAssignment(property)) {
      const name = propertyName(property.name)
      if (name === undefined) continue
      if (ts.isObjectLiteralExpression(property.initializer)) inspectStyleExpression(property.initializer)
      else inspectProperty(property, name, true)
    }
  }
  const inspectProperty = (property: ts.PropertyAssignment, name: string, isInDesignObject: boolean): void => {
    if (inspected.has(property)) return
    inspected.add(property)
    const cssName = name.replace(/[A-Z]/g, match => `-${match.toLowerCase()}`).toLowerCase()
    const literals = expressionLiterals(property.initializer)
    if (!isVisualProperty(cssName) && !isInDesignObject) return
    const inferredProperty = isVisualProperty(cssName) ? cssName : inferDesignProperty(name, literals.map(literal => literal.value).join(' '))
    if (inferredProperty === undefined) return
    if (isRuntimeGeometryExpression(inferredProperty, property.initializer)) return
    for (const literal of literals) {
      findings.push(...classifyDesignValue(file, literal.line, inferredProperty, literal.value))
    }
  }
  const inspectDynamicStyle = (expression: ts.Expression): void => {
    for (const literal of expressionLiterals(expression)) {
      const declarations = literal.value.matchAll(/(?:^|[;\n])\s*([a-z-]+)\s*:\s*([^;\n]+)/gi)
      for (const declaration of declarations) {
        const name = requireValue(declaration[1]).toLowerCase()
        if (isVisualProperty(name)) findings.push(...classifyDesignValue(file, literal.line, name, requireValue(declaration[2])))
      }
    }
  }

  visit(sourceFile)
  return findings
}

function isRuntimeGeometryExpression(property: string, expression: ts.Expression): boolean {
  if (!RUNTIME_GEOMETRY_PROPERTY.test(property)) return false
  let isComputed = false
  const visit = (node: ts.Node): void => {
    if (!ts.isBinaryExpression(node)) {
      ts.forEachChild(node, visit)
      return
    }
    const operator = node.operatorToken.kind
    if (operator === ts.SyntaxKind.PlusToken || operator === ts.SyntaxKind.MinusToken
      || operator === ts.SyntaxKind.AsteriskToken || operator === ts.SyntaxKind.SlashToken
      || operator === ts.SyntaxKind.PercentToken) isComputed = true
    ts.forEachChild(node, visit)
  }
  visit(expression)
  return isComputed
}

function inferCanvasProperty(name: string): string | undefined {
  if (name === 'fillStyle' || name === 'strokeStyle' || name === 'shadowColor') return 'color'
  if (name === 'font') return 'font'
  if (name === 'lineWidth') return 'border-width'
  if (name === 'shadowBlur') return 'shadow-blur'
  if (name === 'globalAlpha') return 'opacity'
  return undefined
}

function isStyleObject(object: ts.ObjectLiteralExpression): boolean {
  const parent = object.parent
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent) && parent.parent.name.getText() === 'style') return true
  if (ts.isPropertyAssignment(parent) && /^(?:style|styles|theme|palette|colors|color)$/i.test(propertyName(parent.name) ?? '')) return true
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && /style|theme|palette|color/i.test(parent.name.text)) return true
  return false
}

function inferDesignProperty(name: string, value: string): string | undefined {
  const normalized = name.toLowerCase().replace(/[A-Z]/g, match => `-${match.toLowerCase()}`)
  if (/opacity|alpha/.test(normalized)) return 'opacity'
  if (DESIGN_NAME_HINT.test(normalized)
    && (COLOR_LITERAL.test(value) || [...COMMON_NAMED_COLORS].some(color => new RegExp(`\\b${color}\\b`, 'i').test(value)))) return 'color'
  if (/font-family|fontfamily/.test(normalized)) return 'font-family'
  if (/font-size|fontsize/.test(normalized)) return 'font-size'
  if (/font-weight|fontweight/.test(normalized)) return 'font-weight'
  if (/line-height|lineheight/.test(normalized)) return 'line-height'
  if (/radius|round/.test(normalized)) return 'border-radius'
  if (/shadow/.test(normalized)) return 'box-shadow'
  if (/duration|delay|motion|transition|animation/.test(normalized)) return 'transition-duration'
  if (/layer|zindex|z-index/.test(normalized)) return 'z-index'
  return undefined
}

function jsonDeclarations(source: string, file: string): DesignAuditFinding[] {
  let parsed: unknown
  try { parsed = JSON.parse(source) } catch { return [] }
  return structuredDeclarations(source, file, parsed)
}

function yamlDeclarations(source: string, file: string): DesignAuditFinding[] {
  let parsed: unknown
  try { parsed = loadYaml(source) } catch { return [] }
  return structuredDeclarations(source, file, parsed)
}

function structuredDeclarations(source: string, file: string, parsed: unknown): DesignAuditFinding[] {
  const findings: DesignAuditFinding[] = []
  const visit = (value: unknown, key: string, isInDesignObject = false): void => {
    const designContext = isInDesignObject || /theme|palette|colors?|styles?/i.test(key)
    if (typeof value === 'string' && (isVisualProperty(key.toLowerCase()) || (designContext && isDesignLiteral(value)))) {
      const marker = JSON.stringify(value)
      const offset = source.indexOf(marker)
      const property = isVisualProperty(key.toLowerCase()) ? key.toLowerCase() : inferDesignProperty(key, value)
      if (property !== undefined) {
        findings.push(...classifyDesignValue(file, lineAt(source, offset < 0 ? 0 : offset), property, value))
      }
    } else if (Array.isArray(value)) value.forEach(item => visit(item, key, designContext))
    else if (value !== null && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey, designContext)
    }
  }
  visit(parsed, '')
  return findings
}

function isDesignLiteral(value: string): boolean {
  return COLOR_LITERAL.test(value) || [...COMMON_NAMED_COLORS].some(color => new RegExp(`\\b${color}\\b`, 'i').test(value)) || hasMeasurement(value)
}

function nsisDeclarations(source: string, file: string): DesignAuditFinding[] {
  const findings: DesignAuditFinding[] = []
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const define = /^\s*!define\s+([A-Za-z0-9_]+)\s+(.+?)\s*$/.exec(line)
    if (define !== null && isDesignNsisName(requireValue(define[1]))) {
      findings.push(...classifyDesignValue(file, index + 1, inferNsisProperty(requireValue(define[1])), requireValue(define[2])))
      continue
    }
    const assignment = /^\s*StrCpy\s+\$([A-Za-z0-9_]+)\s+(.+?)\s*$/.exec(line)
    if (assignment !== null
      && /(color|theme|bg|text|primary|border|hover|pressed|font|size|width|height|spacing|radius|shadow)/i.test(line)) {
      findings.push(...classifyDesignValue(file, index + 1, inferNsisProperty(requireValue(assignment[1])), requireValue(assignment[2])))
    }
    const ctlColors = /^\s*SetCtlColors\s+\S+\s+([a-f0-9]{6,8})\s+([a-f0-9]{6,8})\s*$/i.exec(line)
    if (ctlColors !== null) {
      findings.push(...classifyDesignValue(file, index + 1, 'color', requireValue(ctlColors[1])))
      findings.push(...classifyDesignValue(file, index + 1, 'background-color', requireValue(ctlColors[2])))
    }
  }
  return findings
}

function nativeDeclarations(source: string, file: string): DesignAuditFinding[] {
  const findings: DesignAuditFinding[] = []
  const colorCall = /\b(RGB|SetTextColor|SetBkColor|CreateSolidBrush|CreatePen|Color::MakeARGB)\s*\(/g
  for (const match of source.matchAll(colorCall)) {
    const open = source.indexOf('(', match.index)
    const close = matchingParen(source, open)
    if (close < 0) continue
    const argumentsText = source.slice(open + 1, close)
    const args = splitArguments(argumentsText)
    const literalRgb = match[1] === 'RGB' && args.length === 3 && args.every(arg => /^(?:\d+|0x[\da-f]+)$/i.test(arg.trim()))
    const literalColor = /Color::MakeARGB|SetTextColor|SetBkColor|CreateSolidBrush|CreatePen/.test(requireValue(match[1]))
      && /0x[\da-f]{6,8}|#[\da-f]{3,8}\b/i.test(argumentsText)
    if (literalRgb || literalColor) findings.push(...classifyDesignValue(file, lineAt(source, match.index), 'color', source.slice(match.index, close + 1)))
  }

  const colorAssignment = /\b(?:ARGB|COLORREF|DWORD|COLOR)\s+([_a-z]\w*)\s*=\s*(0x[\da-f]{6,8}|#[\da-f]{3,8})\b/gi
  for (const match of source.matchAll(colorAssignment)) {
    findings.push(...classifyDesignValue(file, lineAt(source, match.index), 'color', requireValue(match[2])))
  }

  const geometryCall = /\b(?:scaled|MulDiv)\s*\(\s*(\d+(?:\.\d+)?)\s*/g
  for (const match of source.matchAll(geometryCall)) {
    findings.push(...classifyDesignValue(file, lineAt(source, match.index), 'width', requireValue(match[1])))
  }
  const geometryAssignment = new RegExp(
    String.raw`\b(?:int|float|double|UINT|LONG|short)\s+([_a-z]\w*(?:width|height|size|radius|margin|padding|spacing|gap|offset|`
      + String.raw`inset|diameter|font|position|origin|left|right|top|bottom)\w*)\s*=\s*(-?\d+(?:\.\d+)?)(?:\s*;)`,
    'gi',
  )
  for (const match of source.matchAll(geometryAssignment)) {
    findings.push(...classifyDesignValue(file, lineAt(source, match.index), 'width', requireValue(match[2])))
  }
  return findings
}

function matchingParen(source: string, open: number): number {
  let depth = 0
  let quote = ''
  for (let index = open; index < source.length; index++) {
    const char = requireValue(source[index])
    if (quote !== '') {
      if (char === '\\') { index++; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '(') depth++
    if (char === ')' && --depth === 0) return index
  }
  return -1
}

function splitArguments(value: string): string[] {
  const args: string[] = []
  let start = 0
  let depth = 0
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '(') depth++
    else if (value[index] === ')') depth--
    else if (value[index] === ',' && depth === 0) { args.push(value.slice(start, index)); start = index + 1 }
  }
  args.push(value.slice(start))
  return args
}

function inferNsisProperty(name: string): string {
  if (/(color|primary|bg|fill|track|border|hover|pressed|texthex|backgroundhex)/i.test(name)) return 'color'
  if (/font.*family/i.test(name)) return 'font-family'
  if (/font.*size/i.test(name)) return 'font-size'
  if (/height|width|diameter|size|radius|position|installerx|installery/i.test(name)) return 'width'
  if (/shadow/i.test(name)) return 'box-shadow'
  return 'spacing'
}

function isDesignNsisName(name: string): boolean {
  return /(color|theme|bg|text|primary|border|hover|pressed|font|size|width|height|spacing|radius|shadow|track|fill)/i.test(name)
}

function registryMetrics(sources: AuditSources): Pick<AuditCounts, 'tokenDefinitions' | 'primitiveTokenDefinitions' | 'semanticTokenDefinitions' | 'componentTokenDefinitions' | 'duplicateSemanticDefinitions' | 'invalidTokenReferences' | 'tokenCycles'> {
  const primitiveNames = [
    ...Object.keys(sources.primitive.tokens),
    ...Object.keys(sources.primitive.colors),
    '--delta-color-value-brand-primary-light',
    '--delta-color-value-brand-primary-dark',
  ]
  const semanticNames = sources.semantic.tokens
  const componentNames = sources.component.tokens
  const publicNames = [
    ...primitiveNames,
    ...semanticNames,
    ...componentNames,
    ...Object.keys(sources.platform.darwin.light),
    ...Object.keys(sources.platform.darwin.dark),
  ]
  const uniqueNames = new Set(publicNames)
  const duplicates = new Set<string>()
  for (const layer of [primitiveNames, semanticNames, componentNames]) {
    const seen = new Set<string>()
    for (const name of layer) {
      if (seen.has(name)) duplicates.add(name)
      seen.add(name)
    }
  }
  const layerNames = [new Set(primitiveNames), new Set(semanticNames), new Set(componentNames)]
  for (let left = 0; left < layerNames.length; left++) {
    for (let right = left + 1; right < layerNames.length; right++) {
      for (const name of requireValue(layerNames[left])) if (requireValue(layerNames[right]).has(name)) duplicates.add(name)
    }
  }

  let invalidTokenReferences = 0
  const cyclicTokens = new Set<string>()
  for (const theme of ['light', 'dark'] as const) {
    const themeValues = theme === 'light' ? sources.light.tokens : sources.dark.tokens
    const definitions = new Map<string, string>([
      ...Object.entries(sources.primitive.tokens),
      ...Object.entries(sources.primitive.colors),
      ['--delta-color-value-brand-primary-light', sources.primitive.brand.primary.light],
      ['--delta-color-value-brand-primary-dark', sources.primitive.brand.primary.dark],
      ...Object.entries(themeValues),
      ...Object.entries(sources.platform.darwin[theme]),
    ])
    const graph = new Map<string, string[]>()
    for (const [name, value] of definitions) {
      const references = [
        ...[...value.matchAll(/var\(\s*(--delta-[a-z0-9-]+)/gi)].map(match => requireValue(match[1])),
        ...[...value.matchAll(/\{(--delta-[a-z0-9-]+)\}/gi)].map(match => requireValue(match[1])),
      ]
      for (const reference of references) if (!definitions.has(reference)) invalidTokenReferences++
      graph.set(name, references.filter(reference => definitions.has(reference)))
    }
    const visiting = new Set<string>()
    const visited = new Set<string>()
    const visit = (name: string, path: string[]): void => {
      if (visiting.has(name)) {
        const cycleStart = path.indexOf(name)
        for (const token of path.slice(cycleStart < 0 ? 0 : cycleStart)) cyclicTokens.add(token)
        return
      }
      if (visited.has(name)) return
      visiting.add(name)
      for (const reference of graph.get(name) ?? []) visit(reference, [...path, name])
      visiting.delete(name)
      visited.add(name)
    }
    for (const name of graph.keys()) visit(name, [])
  }
  return {
    tokenDefinitions: uniqueNames.size,
    primitiveTokenDefinitions: new Set(primitiveNames).size,
    semanticTokenDefinitions: new Set(semanticNames).size,
    componentTokenDefinitions: new Set(componentNames).size,
    duplicateSemanticDefinitions: duplicates.size,
    invalidTokenReferences,
    tokenCycles: cyclicTokens.size,
  }
}

function legacyTokenDefinitionNames(root: string, files: string[], revision: string, blobs: Map<string, string>): Set<string> {
  const definitions = new Set<string>()
  const sources = [
    ...files.map(file => contentFor(root, file, revision, blobs)),
    ...baselineGeneratedSources(root, revision),
  ]
  for (const source of sources) {
    for (const match of source.matchAll(DIRECT_TOKEN_DEFINITION)) {
      definitions.add(requireValue(match[1]).toLowerCase())
    }
  }
  return definitions
}

function baselineGeneratedSources(root: string, revision: string): string[] {
  const files = (runGit(root, ['ls-tree', '-rz', '--name-only', revision, '--', ...GENERATED_FILES]) as string)
    .split('\0').filter(Boolean).map(normalizeRepoPath)
  if (files.length === 0) return []
  const blobs = baselineBlobs(root, revision, files)
  return files.map(file => requireValue(blobs.get(file)))
}

function dynamicTokenDefinitionNames(source: string): Set<string> {
  const definitions = new Set<string>()
  for (const match of source.matchAll(DIRECT_TOKEN_DEFINITION)) {
    definitions.add(requireValue(match[1]).toLowerCase())
  }
  for (const match of source.matchAll(SET_PROPERTY_TOKEN_DEFINITION)) {
    definitions.add(requireValue(match[1]).toLowerCase())
  }
  return definitions
}

function isDesignTokenReference(name: string): boolean {
  const normalizedName = name.toLowerCase()
  return /--(?:dsh|dsw|dsl|ds)-/i.test(name)
    || normalizedName.startsWith('--delta-alias-')
    || DELTA_DESIGN_TOKEN_PREFIX.test(normalizedName)
}

function auditSource(
  root: string,
  files: string[],
  sources: AuditSources,
  revision?: string,
  blobs?: Map<string, string>,
): {
  counts: AuditCounts
  findings: DesignAuditFinding[]
  byCategory: Record<string, number>
} {
  measurementUsageCounts = measurementUsage(root, files, revision, blobs)
  const tokenNames = new Set([
    ...Object.keys(sources.primitive.tokens), ...Object.keys(sources.primitive.colors),
    '--delta-color-value-brand-primary-light', '--delta-color-value-brand-primary-dark',
    ...sources.semantic.tokens, ...sources.component.tokens,
    ...Object.keys(sources.platform.darwin.light), ...Object.keys(sources.platform.darwin.dark),
  ])
  const findings: DesignAuditFinding[] = []
  const tokenReferences = new Map<string, number>()
  let legacyDesignTokens = 0
  let deepSeekDesignTokens = 0
  let visualSourceFilesAudited = 0
  const sourceContents: Array<{ file: string; source: string }> = []
  for (const file of files) {
    const source = contentFor(root, file, revision, blobs)
    sourceContents.push({ file, source })
    const extension = extname(file).toLowerCase()
    if (!isTestOnlyPath(file) && !TOKEN_SOURCE_FILES.has(file)) {
      visualSourceFilesAudited++
      if (CSS_EXTENSIONS.has(extension)) findings.push(...cssDeclarations(source, file))
      else if (SCRIPT_EXTENSIONS.has(extension)) findings.push(...scriptDeclarations(source, file))
      else if (extension === '.json') findings.push(...jsonDeclarations(source, file))
      else if (extension === '.yaml' || extension === '.yml') findings.push(...yamlDeclarations(source, file))
      else if (extension === '.svg' || extension === '.html' || extension === '.htm') findings.push(...markupDeclarations(source, file))
      else if (extension === '.nsh') findings.push(...nsisDeclarations(source, file))
      else if (['.cpp', '.h', '.hpp'].includes(extension)) findings.push(...nativeDeclarations(source, file))
    }

    for (const _match of source.matchAll(LEGACY_TOKEN)) legacyDesignTokens++
    for (const _match of source.matchAll(LEGACY_BRAND_TOKEN)) deepSeekDesignTokens++
    if (!isTestOnlyPath(file)) {
      for (const match of source.matchAll(TOKEN_REFERENCE)) {
        const name = requireValue(match[1]).toLowerCase()
        tokenReferences.set(name, (tokenReferences.get(name) ?? 0) + 1)
      }
    }
  }
  if (revision !== undefined) {
    for (const source of baselineGeneratedSources(root, revision)) {
      sourceContents.push({ file: 'generated:baseline', source })
      for (const _match of source.matchAll(LEGACY_TOKEN)) legacyDesignTokens++
      for (const _match of source.matchAll(LEGACY_BRAND_TOKEN)) deepSeekDesignTokens++
      for (const match of source.matchAll(TOKEN_REFERENCE)) {
        const name = requireValue(match[1]).toLowerCase()
        tokenReferences.set(name, (tokenReferences.get(name) ?? 0) + 1)
      }
    }
  }
  const registry = revision === undefined ? registryMetrics(sources) : undefined
  const historicalNames = revision === undefined ? undefined : legacyTokenDefinitionNames(root, files, revision, requireValue(blobs))
  const measuredNames = historicalNames ?? tokenNames
  const unusedTokens = [...measuredNames].filter(name => (tokenReferences.get(name.toLowerCase()) ?? 0) === 0).length
  const knownDefinitions = new Set([
    ...(historicalNames ?? tokenNames),
    ...sourceContents.filter(({ file }) => !isTestOnlyPath(file)).flatMap(({ source }) => [...dynamicTokenDefinitionNames(source)]),
  ].map(name => name.toLowerCase()))
  let unresolvedSourceReferences = 0
  let invalidTokenReferences = registry?.invalidTokenReferences ?? 0
  for (const { file, source } of sourceContents) {
    if (isTestOnlyPath(file)) continue
    for (const match of source.matchAll(TOKEN_REFERENCE)) {
      const name = requireValue(match[1]).toLowerCase()
      if (!knownDefinitions.has(name)) {
        unresolvedSourceReferences++
        if (isDesignTokenReference(name)) invalidTokenReferences++
      }
    }
  }
  const definitions = registry === undefined
    ? {
      tokenDefinitions: requireValue(historicalNames).size,
      // The pre-refactor sources did not declare typed primitive, semantic, or component layers.
      primitiveTokenDefinitions: 0,
      semanticTokenDefinitions: 0,
      componentTokenDefinitions: 0,
      duplicateSemanticDefinitions: 0,
      invalidTokenReferences,
      unresolvedVariableReferences: unresolvedSourceReferences,
      tokenCycles: 0,
    }
    : { ...registry, invalidTokenReferences, unresolvedVariableReferences: unresolvedSourceReferences }
  const counts: AuditCounts = {
    ...definitions,
    unusedTokens,
    legacyDesignTokens,
    deepSeekDesignTokens,
    unauthorizedDesignLiterals: findings.length,
    sourceFilesScanned: files.length,
    visualSourceFilesAudited,
    independentDesignExports: publicDesignPackageCount(root, files, revision, blobs),
    independentColorPaletteFiles: colorPaletteFileCount(findings),
  }
  const categories = [...new Set(findings.map(finding => finding.category))].sort()
  const byCategory = Object.fromEntries(
    categories.map(category => [
      category,
      findings.filter(finding => finding.category === category).length,
    ]),
  )
  const sortedFindings = findings.sort((left, right) =>
    left.file.localeCompare(right.file)
    || left.line - right.line
    || left.property.localeCompare(right.property))
  return { counts, findings: sortedFindings, byCategory }
}

function isTestOnlyPath(file: string): boolean {
  return file.split('/').some(segment => ['test', 'tests', '__tests__', 'fixtures'].includes(segment.toLowerCase()))
}

function colorPaletteFileCount(findings: DesignAuditFinding[]): number {
  const colorsByFile = new Map<string, Set<string>>()
  for (const finding of findings) {
    if (finding.category !== 'color') continue
    const values = colorsByFile.get(finding.file) ?? new Set<string>()
    values.add(finding.value.toLowerCase())
    colorsByFile.set(finding.file, values)
  }
  return [...colorsByFile.values()].filter(colors => colors.size >= 2).length
}

function publicDesignPackageCount(root: string, files: string[], revision?: string, blobs?: Map<string, string>): number {
  let count = 0
  for (const file of files.filter(path => path.endsWith('/package.json') && path.includes('/ui-theme/'))) {
    let manifest: unknown
    try { manifest = JSON.parse(contentFor(root, file, revision, blobs)) } catch { continue }
    if (manifest !== null && typeof manifest === 'object' && 'name' in manifest && 'exports' in manifest
      && typeof manifest.name === 'string' && manifest.name.includes('ui-theme')) count++
  }
  return count
}

export function writeDesignAudit(
  root: string,
  sources: AuditSources,
  paths: { report: string },
  baselineRevision: string,
  isCheckMode = false,
): DesignAuditReport {
  const baselineFiles = sourceFiles(root, baselineRevision)
  const currentFiles = sourceFiles(root)
  const blobs = baselineBlobs(root, baselineRevision, baselineFiles)
  const baseline = auditSource(root, baselineFiles, sources, baselineRevision, blobs)
  const current = auditSource(root, currentFiles, sources)
  const revision = (runGit(root, ['rev-parse', baselineRevision]) as string).trim()
  const report: DesignAuditReport = {
    schemaVersion: 1,
    baseline: { revision, counts: baseline.counts },
    current: { counts: current.counts, findings: current.findings, byCategory: current.byCategory },
    methodology: {
      scopeRoots: SOURCE_ROOTS,
      parsers: ['TypeScript compiler AST', 'JSDOM CSSOM with source-preserving declaration parsing', 'HTML style and SVG attributes', 'JSON.parse', 'js-yaml', 'NSIS directives', 'C++ native color and geometry calls'],
      localColorPaletteRule: 'A production source file is counted when it contains at least two distinct parsed raw color declarations.',
    },
    exclusions: {
      generatedArtifacts: [...GENERATED_FILES].sort(),
      tokenSources: [...TOKEN_SOURCE_FILES].sort(),
      structuralValues: [...ALLOWED_KEYWORDS].sort(),
    },
  }
  const outputPath = resolve(root, paths.report)
  const contents = `${JSON.stringify(report, null, 2)}\n`
  const previous = (() => { try { return readFileSync(outputPath, 'utf8') } catch { return '' } })()
  if (previous !== contents) {
    if (isCheckMode) throw new Error('Design audit report is stale. Run pnpm run design:audit to refresh packages/client/ui-theme/generated/design-audit.json.')
    mkdirSync(dirname(outputPath), { recursive: true })
    writeFileSync(outputPath, contents, 'utf8')
  }
  return report
}

export function auditDesignSystem(
  root: string,
  sources: AuditSources,
  reportPath: string,
  baselineRevision: string,
  isCheckMode = false,
): DesignAuditReport {
  return writeDesignAudit(root, sources, { report: reportPath }, baselineRevision, isCheckMode)
}
