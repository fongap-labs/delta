/** Validate the versioned upgrade-guide changelog and additions since a base commit. */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { rcompare, valid } from 'semver'
import { fromMarkdown } from 'mdast-util-from-markdown'

const ROOT = resolve(import.meta.dirname, '..')
const GUIDE_ROOT = 'docs/upgrade-guide'
const CHANGELOG_PATH = `${GUIDE_ROOT}/CHANGELOG.md`
const GUIDE_TITLE = '# 升级指南'
const GUIDE_SECTIONS = ['变更', '迁移']
const SEMVER = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?`
const LEGACY_PATH = new RegExp(`^v(${SEMVER})/([a-z0-9]+(?:-[a-z0-9]+)*)/guide\\.md$`, 'u')

interface GuideEntry {
  version: string
  slug: string
  anchor: string
  heading: string
  start: number
  end: number
}

interface GuideHeading {
  depth: number
  source: string
  start: number
  end: number
}

function headings(source: string): GuideHeading[] {
  return fromMarkdown(source).children.flatMap((node) => {
    if (node.type !== 'heading' || node.position?.start.offset === undefined || node.position.end.offset === undefined) return []
    return [{
      depth: node.depth,
      source: source.slice(node.position.start.offset, node.position.end.offset),
      start: node.position.start.offset,
      end: node.position.end.offset,
    }]
  })
}

function versionSlug(version: string): string {
  return `v${version.replace(/[^a-z0-9]+/giu, '-')}`
}

function legacyEntries(paths: readonly string[]): GuideEntry[] {
  return paths.flatMap((path) => {
    const relative = path.startsWith(`${GUIDE_ROOT}/`) ? path.slice(GUIDE_ROOT.length + 1) : path
    const match = LEGACY_PATH.exec(relative)
    if (match === null) return []
    const version = match[1] as string
    const slug = match[2] as string
    return [{ version, slug, anchor: `upgrade-${versionSlug(version)}-${slug}`, heading: '', start: 0, end: 0 }]
  })
}

function changelogEntries(source: string): { entries: GuideEntry[]; violations: string[] } {
  const violations: string[] = []
  const nodes = headings(source)
  const firstHeading = nodes[0]
  if (firstHeading?.depth !== 1 || firstHeading.source !== GUIDE_TITLE) violations.push(`must start with ${JSON.stringify(GUIDE_TITLE)}`)

  const entries: GuideEntry[] = []
  const seenVersions = new Set<string>()
  const seenAnchors = new Set<string>()
  let version: string | undefined
  let previousVersion: string | undefined
  for (const [index, heading] of nodes.entries()) {
    if (heading.depth === 2) {
      const match = new RegExp(`^## v(${SEMVER})$`, 'u').exec(heading.source)
      const captured = match?.[1]
      if (captured === undefined || valid(captured) === null) {
        violations.push(`${CHANGELOG_PATH}:${heading.source}: expected a v<semver> section`)
        version = undefined
        continue
      }
      version = captured
      if (seenVersions.has(version)) violations.push(`${CHANGELOG_PATH}: duplicate version v${version}`)
      seenVersions.add(version)
      if (previousVersion !== undefined && rcompare(previousVersion, version) > 0) {
        violations.push(`${CHANGELOG_PATH}: versions must be ordered newest first; v${version} follows v${previousVersion}`)
      }
      previousVersion = version
      continue
    }
    if (heading.depth !== 3) continue
    if (version === undefined) {
      violations.push(`${CHANGELOG_PATH}:${heading.source}: entry must belong to a valid version section`)
      continue
    }
    const title = /^### .+$/u.test(heading.source)
    if (!title) violations.push(`${CHANGELOG_PATH}:${heading.source}: upgrade entry requires a title`)
    const prefix = source.slice((nodes[index - 1]?.end ?? 0), heading.start).trimEnd()
    const anchor = /^<a id="([a-z0-9-]+)"><\/a>$/u.exec(prefix.split(/\r?\n/u).at(-1) ?? '')?.[1]
    const expectedPrefix = `upgrade-${versionSlug(version)}-`
    const slug = anchor?.startsWith(expectedPrefix) ? anchor.slice(expectedPrefix.length) : ''
    if (slug === '' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug)) {
      violations.push(`${CHANGELOG_PATH}:${heading.source}: expected a stable upgrade-guide anchor for v${version}`)
    }
    if (anchor !== undefined && seenAnchors.has(anchor)) violations.push(`${CHANGELOG_PATH}: duplicate anchor ${anchor}`)
    if (anchor !== undefined) seenAnchors.add(anchor)

    const end = nodes.slice(index + 1).find(node => node.depth <= 3)?.start ?? source.length
    const entryHeadings = nodes.filter(node => node.depth === 4 && node.start > heading.end && node.start < end).map(node => node.source)
    const expectedSections = GUIDE_SECTIONS.map(section => `#### ${section}`)
    if (JSON.stringify(entryHeadings) !== JSON.stringify(expectedSections)) {
      violations.push(`${CHANGELOG_PATH}:${heading.source}: headings must be ${expectedSections.map(item => JSON.stringify(item)).join(', ')} in order; got ${entryHeadings.map(item => JSON.stringify(item)).join(', ') || 'none'}`)
    }
    const excerpt = source.slice(heading.end, end)
    if (!/^\s*> \*\*摘要：\*\* \S/mu.test(excerpt)) violations.push(`${CHANGELOG_PATH}:${heading.source}: add a non-empty summary after the title`)
    if (slug !== '') entries.push({ version, slug, anchor: anchor as string, heading: heading.source, start: heading.start, end })
  }
  if (entries.length === 0 && nodes.length > 1) violations.push(`${CHANGELOG_PATH}: add at least one versioned upgrade entry`)
  return { entries, violations }
}

function guideEntriesAtTree(root: string, ref: string): GuideEntry[] {
  const git = (args: readonly string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const paths = git(['ls-tree', '-r', '-z', '--name-only', ref, '--', GUIDE_ROOT]).split('\0').filter(Boolean)
  if (paths.includes(CHANGELOG_PATH)) return changelogEntries(git(['show', `${ref}:${CHANGELOG_PATH}`])).entries
  return legacyEntries(paths)
}

/** Return the version/item keys found in one checkout's guide history. */
function guideEntriesAtRoot(root: string): GuideEntry[] {
  const file = join(root, CHANGELOG_PATH)
  if (existsSync(file)) return changelogEntries(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')).entries
  const directory = join(root, GUIDE_ROOT)
  if (!existsSync(directory)) return []
  const paths = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => join(entry.parentPath, entry.name).slice(directory.length + 1).split(sep).join('/'))
  return legacyEntries(paths)
}

/** Report upgrade-guide changelog violations. */
export function collectUpgradeGuideViolations(root: string): string[] {
  const directory = join(root, GUIDE_ROOT)
  if (!existsSync(directory)) return []
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => join(entry.parentPath, entry.name).slice(directory.length + 1).split(sep).join('/'))
    .sort()
  const violations = files.filter(file => file !== 'CHANGELOG.md')
    .map(file => `${GUIDE_ROOT}/${file}: only CHANGELOG.md belongs in ${GUIDE_ROOT}`)
  const changelog = join(directory, 'CHANGELOG.md')
  if (!existsSync(changelog)) return violations
  const source = readFileSync(changelog, 'utf8').replaceAll('\r\n', '\n')
  return [...violations, ...changelogEntries(source).violations]
}

/**
 * Report entries added outside the current root version, allowing backports already present on their release branch.
 * @param root - Repository root containing a Git checkout with an `origin` remote.
 * @param base - Commit that the working tree is compared against.
 * @returns diagnostics for newly introduced entries in older versions.
 */
export function collectStaleUpgradeGuideAdditions(root: string, base: string): string[] {
  const git = (args: readonly string[]): string => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error: unknown) {
      const stderr = (error as { stderr?: unknown }).stderr
      throw new Error(`\`git ${args.join(' ')}\` failed: ${typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : String(error)}`, { cause: error })
    }
  }
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown }
  if (typeof version !== 'string' || valid(version) === null) throw new Error('package.json: version must be a semantic version')
  const currentIds = new Set(guideEntriesAtRoot(root).map(entry => `${entry.version}/${entry.slug}`))
  const baseEntries = guideEntriesAtTree(root, base)
  const baseIds = new Set(baseEntries.map(entry => `${entry.version}/${entry.slug}`))
  const added = [...currentIds].filter(id => !baseIds.has(id))
  const released = new Map<string, ReadonlySet<string>>()
  const releasedEntries = (line: string): ReadonlySet<string> => {
    const tip = git(['ls-remote', 'origin', `refs/heads/release/dsh-${line}`]).split('\t')[0]?.trim() ?? ''
    if (tip === '') return new Set()
    if (spawnSync('git', ['cat-file', '-e', `${tip}^{commit}`], { cwd: root, stdio: 'ignore' }).status !== 0) {
      const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true'
      git(['-c', 'maintenance.auto=false', '-c', 'gc.auto=0', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', ...(shallow ? ['--depth=1', '--filter=blob:none'] : []), 'origin', tip])
    }
    return new Set(guideEntriesAtTree(root, tip).map(entry => `${entry.version}/${entry.slug}`))
  }
  return added.flatMap((id) => {
    const [entryVersion, slug] = id.split('/') as [string, string]
    if (entryVersion === version) return []
    const line = /^(\d+\.\d+\.\d+)/u.exec(entryVersion)?.[1]
    if (line === undefined) return [`${CHANGELOG_PATH}#upgrade-${versionSlug(entryVersion)}-${slug}: invalid versioned entry`]
    if (!released.has(line)) released.set(line, releasedEntries(line))
    if (released.get(line)?.has(id)) return []
    return [`${CHANGELOG_PATH}#upgrade-${versionSlug(entryVersion)}-${slug}: new entries must be under v${version}; move this entry to the current version section`]
  })
}

/** Find the release version governing a code fence in the aggregated changelog. */
export function upgradeGuideVersionAtLine(source: string, line: number): string | undefined {
  let version: string | undefined
  for (const heading of headings(source)) {
    if (heading.depth !== 2) continue
    const match = new RegExp(`^## v(${SEMVER})$`, 'u').exec(heading.source)
    if (match !== null && heading.start >= 0 && source.slice(0, heading.start).split('\n').length <= line) version = match[1]
  }
  return version
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const { values } = parseArgs({ options: { base: { type: 'string' } } })
  const violations = collectUpgradeGuideViolations(ROOT)
  try {
    if (values.base !== undefined) violations.push(...collectStaleUpgradeGuideAdditions(ROOT, values.base))
  } catch (error: unknown) {
    violations.push(`cannot check guide entries added since ${values.base ?? ''}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (violations.length > 0) {
    process.stderr.write('verify-upgrade-guides: violations found:\n')
    for (const violation of violations) process.stderr.write(`  ${violation}\n`)
    process.exit(1)
  }
  process.stdout.write('verify-upgrade-guides: upgrade-guide changelog conforms.\n')
}
