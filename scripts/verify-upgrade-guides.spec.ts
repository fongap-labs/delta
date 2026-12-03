import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collectStaleUpgradeGuideAdditions, collectUpgradeGuideViolations } from './verify-upgrade-guides.ts'

const roots: string[] = []
const CHANGELOG = 'docs/upgrade-guide/CHANGELOG.md'
const MESSAGE = ': new entries must be under v0.2.2-rc.1; move this entry to the current version section'
const fence = String.fromCharCode(96).repeat(3)

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface Guide {
  readonly version: string
  readonly slug: string
  readonly title?: string
  readonly summary?: string
  readonly changeHeading?: string
  readonly migrationHeading?: string
  readonly body?: readonly string[]
}

function versionSlug(version: string): string {
  return `v${version.replace(/[^a-z0-9]+/giu, '-')}`
}

function changelog(guides: readonly Guide[]): string {
  const lines = ['# 升级指南', '', '按版本记录行为变更和迁移步骤。', '']
  let previousVersion: string | undefined
  for (const guide of guides) {
    if (guide.version !== previousVersion) {
      lines.push(`## v${guide.version}`, '')
      previousVersion = guide.version
    } else lines.push('')
    lines.push(`<a id="upgrade-${versionSlug(guide.version)}-${guide.slug}"></a>`, '', `### ${guide.title ?? '功能变更'}`, '',
      `> **摘要：** ${guide.summary ?? '说明受影响的行为。'}`, '', `#### ${guide.changeHeading ?? '变更'}`, '', '行为说明。',
      ...(guide.body ?? []), '', `#### ${guide.migrationHeading ?? '迁移'}`, '', '1. 按需调整配置。', '')
  }
  return lines.join('\n')
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [file, source] of Object.entries(files)) {
    const path = join(root, 'docs/upgrade-guide', file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
  }
}

function fixtureRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-upgrade-guides-'))
  roots.push(root)
  writeTree(root, files)
  return root
}

function writeChangelog(root: string, guides: readonly Guide[]): void {
  const path = join(root, CHANGELOG)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, changelog(guides))
}

/** Run Git with an identity and no user or system configuration. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=master', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
}

function commit(root: string, version: string, guides: readonly Guide[]): void {
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({ version })}\n`)
  writeChangelog(root, guides)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', version)
}

describe('upgrade guide changelog validation', () => {
  it('accepts several entries for a version that is not released yet', () => {
    expect(collectUpgradeGuideViolations(fixtureRoot({}))).toEqual([])
    const root = fixtureRoot({ 'CHANGELOG.md': changelog([
      { version: '1.0.0', slug: 'profile-flag' },
      { version: '0.1.7-rc.2', slug: 'settings-migration', body: [
        `${fence}md`, '# fenced headings are content', fence,
      ] },
    ]).replaceAll('\n', '\r\n') })
    expect(collectUpgradeGuideViolations(root)).toEqual([])
  })

  it('rejects files stored beside the versioned changelog and in legacy guide folders', () => {
    const root = fixtureRoot({
      'CHANGELOG.md': changelog([{ version: '0.1.7', slug: 'profile-flag' }]),
      'README.md': '# Old index\n',
      'v0.1.7/profile-flag/guide.md': '# Duplicate guide\n',
    })
    expect(collectUpgradeGuideViolations(root)).toEqual([
      'docs/upgrade-guide/README.md: only CHANGELOG.md belongs in docs/upgrade-guide',
      'docs/upgrade-guide/v0.1.7/profile-flag/guide.md: only CHANGELOG.md belongs in docs/upgrade-guide',
    ])
  })

  it('rejects changelogs with invalid versions, ordering, anchors, summaries, or headings', () => {
    const valid = changelog([
      { version: '0.2.0', slug: 'profile-flag' },
      { version: '0.1.0', slug: 'settings-migration' },
    ])
    const reversed = changelog([
      { version: '0.1.0', slug: 'old' },
      { version: '0.2.0', slug: 'new' },
    ])
    const invalidAnchor = changelog([{ version: '0.1.0', slug: 'item' }])
      .replace('upgrade-v0-1-0-item', 'upgrade-invalid-item')
      .replace('> **摘要：** 说明受影响的行为。', '> **摘要：**')
      .replace('#### 变更', '#### Change')
    const invalidVersion = changelog([{ version: '0.1.0', slug: 'item' }]).replace('## v0.1.0', '## vnot-semver')
    const violations = collectUpgradeGuideViolations(fixtureRoot({
      'CHANGELOG.md': `${valid}\n${reversed}\n${invalidAnchor}\n${invalidVersion}`,
    }))
    expect(violations.some(value => value.includes('versions must be ordered newest first'))).toBe(true)
    expect(violations.some(value => value.includes('expected a v<semver> section'))).toBe(true)
    expect(violations.some(value => value.includes('expected a stable upgrade-guide anchor'))).toBe(true)
    expect(violations.some(value => value.includes('add a non-empty summary'))).toBe(true)
    expect(violations.some(value => value.includes('headings must be "#### 变更", "#### 迁移"'))).toBe(true)
  })

  describe('entries added since the base commit', () => {
    beforeEach(() => {
      vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    })
    afterEach(() => vi.unstubAllEnvs())

    function originRoot(): string {
      const origin = fixtureRoot({})
      git(origin, 'init', '-q')
      commit(origin, '0.2.2-alpha.3', [
        { version: '0.2.2-alpha.3', slug: 'frozen' },
        { version: '0.2.2-alpha.3', slug: 'moving' },
        { version: '0.2.1-rc.4', slug: 'existing-backport' },
      ])
      git(origin, 'checkout', '-q', '-b', 'release/dsh-0.2.1')
      commit(origin, '0.2.1-rc.4', [
        { version: '0.2.1-rc.4', slug: 'existing-backport' },
        { version: '0.2.1-rc.4', slug: 'backport' },
      ])
      git(origin, 'checkout', '-q', 'master')
      return origin
    }

    function bumpedClone(origin: string, guides: readonly Guide[], ...cloneArgs: string[]): string {
      const root = fixtureRoot({})
      git(root, 'clone', '-q', '--single-branch', ...cloneArgs, origin, '.')
      writeFileSync(join(root, 'package.json'), `${JSON.stringify({ version: '0.2.2-rc.1' })}\n`)
      writeChangelog(root, guides)
      git(root, 'add', '-A')
      return root
    }

    it('accepts additions for the current version and edits to existing entries', () => {
      const origin = originRoot()
      const root = bumpedClone(origin, [
        { version: '0.2.2-rc.1', slug: 'current' },
        { version: '0.2.2-alpha.3', slug: 'frozen', summary: '修订后的摘要。' },
        { version: '0.2.1-rc.4', slug: 'existing-backport' },
      ])
      expect(collectStaleUpgradeGuideAdditions(root, 'HEAD')).toEqual([])
    })

    it('rejects older additions unless they already exist on a release branch', () => {
      const origin = originRoot()
      const root = bumpedClone(origin, [
        { version: '0.2.2-alpha.3', slug: 'frozen' },
        { version: '0.2.2-alpha.3', slug: 'stale' },
        { version: '0.2.1-rc.4', slug: 'existing-backport' },
        { version: '0.2.1-rc.4', slug: 'backport' },
        { version: '0.2.0-rc.2', slug: 'no-branch' },
      ])
      expect(collectStaleUpgradeGuideAdditions(root, 'HEAD')).toEqual([
        `${CHANGELOG}#upgrade-v0-2-0-rc-2-no-branch${MESSAGE}`,
        `${CHANGELOG}#upgrade-v0-2-1-rc-4-backport${MESSAGE}`,
        `${CHANGELOG}#upgrade-v0-2-2-alpha-3-stale${MESSAGE}`,
      ])
      expect(git(root, 'for-each-ref', 'refs/remotes/origin/release')).toBe('')
    })

    it('loads release branch tips in shallow clones without truncating existing history', () => {
      const origin = originRoot()
      git(origin, 'merge', '-q', '--no-edit', 'release/dsh-0.2.1')
      commit(origin, '0.2.2-alpha.3', [
        { version: '0.2.2-alpha.3', slug: 'frozen' },
        { version: '0.2.2-alpha.3', slug: 'moving' },
        { version: '0.2.1-rc.4', slug: 'existing-backport' },
        { version: '0.2.1-rc.4', slug: 'backport' },
        { version: '0.2.2-alpha.3', slug: 'later' },
      ])
      const root = bumpedClone(`file://${origin}`, [
        { version: '0.2.2-alpha.3', slug: 'frozen' },
        { version: '0.2.2-alpha.3', slug: 'moving' },
        { version: '0.2.1-rc.4', slug: 'existing-backport' },
        { version: '0.2.1-rc.4', slug: 'backport-again' },
      ], '--depth=3')
      const history = git(root, 'rev-list', 'HEAD')
      expect(git(root, 'rev-parse', '--is-shallow-repository').trim()).toBe('true')
      expect(collectStaleUpgradeGuideAdditions(root, 'HEAD')).toEqual([
        `${CHANGELOG}#upgrade-v0-2-1-rc-4-backport-again${MESSAGE}`,
      ])
      expect(git(root, 'rev-list', 'HEAD')).toBe(history)

      git(origin, 'checkout', '-q', 'release/dsh-0.2.1')
      commit(origin, '0.2.1-rc.5', [
        { version: '0.2.1-rc.4', slug: 'existing-backport' },
        { version: '0.2.1-rc.4', slug: 'backport' },
        { version: '0.2.1-rc.4', slug: 'backport-again' },
      ])
      expect(collectStaleUpgradeGuideAdditions(root, 'HEAD')).toEqual([])
      expect(git(root, 'rev-list', 'HEAD')).toBe(history)
    })

    it('reports an error when the base reference does not exist', () => {
      const root = bumpedClone(originRoot(), [])
      expect(() => collectStaleUpgradeGuideAdditions(root, 'no-such-ref')).toThrow(/git ls-tree .*no-such-ref/u)
    })
  })
})
