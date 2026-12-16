import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultLegacySource, defaultMigrationTarget, migrateDeltaHome } from './migrate-delta-home.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(): { root: string; from: string; to: string } {
  const root = mkdtempSync(join(tmpdir(), 'delta-home-migration-'))
  roots.push(root)
  return { root, from: join(root, 'legacy-dsh-home'), to: join(root, 'delta-home') }
}

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

describe('explicit Delta home migration', () => {
  it('defaults to an explicit legacy source and Delta-owned target without sharing roots', () => {
    expect(defaultLegacySource({ DSH_HOME: '~/legacy' })).toBe(join(homedir(), 'legacy'))
    expect(defaultLegacySource({})).toBe(join(homedir(), '.dsh'))
    expect(defaultMigrationTarget({ DSH_HOME: '~/legacy' })).toBe(join(homedir(), '.delta'))
    expect(defaultMigrationTarget({ DELTA_HOME: '~/delta' })).toBe(join(homedir(), 'delta'))
  })

  it('copies sessions, config, credentials, workspace and plugin state while preserving the source', () => {
    const f = fixture()
    write(join(f.from, 'sessions', 's1', 'events.jsonl'), '{"type":"session/created"}\n')
    write(join(f.from, 'profiles', 'web', 'cordis.patch.yml'), '- id: settings\n')
    write(join(f.from, '.credentials.yaml'), 'deepseek:\n  apiKey: fixture\n')
    write(join(f.from, 'storages', 'workspace.json'), '{"workspaces":["w1"]}\n')
    write(join(f.from, 'skills', 'local', 'SKILL.md'), '# local\n')

    const result = migrateDeltaHome({ from: f.from, to: f.to })
    expect(result).toMatchObject({ status: 'migrated', copiedFiles: 5, copiedDirectories: 7 })
    expect(result.copiedBytes).toBeGreaterThan(0)
    expect(readFileSync(join(f.to, 'sessions', 's1', 'events.jsonl'), 'utf8')).toContain('session/created')
    expect(readFileSync(join(f.to, '.credentials.yaml'), 'utf8')).toContain('fixture')
    expect(readFileSync(join(f.to, 'storages', 'workspace.json'), 'utf8')).toContain('w1')
    expect(readFileSync(join(f.to, 'skills', 'local', 'SKILL.md'), 'utf8')).toBe('# local\n')
    expect(existsSync(join(f.from, 'sessions', 's1', 'events.jsonl'))).toBe(true)
  })

  it('is repeatable and merges only newly added source files without overwriting target data', () => {
    const f = fixture()
    write(join(f.from, 'sessions', 's1', 'events.jsonl'), 'first\n')
    expect(migrateDeltaHome({ from: f.from, to: f.to }).status).toBe('migrated')
    write(join(f.to, 'delta-only.txt'), 'keep\n')
    expect(migrateDeltaHome({ from: f.from, to: f.to })).toMatchObject({ status: 'already-migrated', copiedFiles: 0 })
    write(join(f.from, 'sessions', 's1', 'extra.jsonl'), 'second\n')
    expect(migrateDeltaHome({ from: f.from, to: f.to })).toMatchObject({ status: 'merged', copiedFiles: 1, skippedFiles: 1 })
    expect(readFileSync(join(f.to, 'delta-only.txt'), 'utf8')).toBe('keep\n')
    expect(readFileSync(join(f.to, 'sessions', 's1', 'extra.jsonl'), 'utf8')).toBe('second\n')
  })

  it('dry-run reports the plan without creating or modifying the target', () => {
    const f = fixture()
    write(join(f.from, 'config', 'settings.json'), '{}\n')
    const result = migrateDeltaHome({ from: f.from, to: f.to, dryRun: true })
    expect(result).toMatchObject({ status: 'dry-run', copiedFiles: 1 })
    expect(existsSync(f.to)).toBe(false)
  })

  it('fails on a target conflict before modifying target data and preserves the source', () => {
    const f = fixture()
    write(join(f.from, 'sessions', 's1', 'events.jsonl'), 'legacy\n')
    write(join(f.to, 'sessions', 's1', 'events.jsonl'), 'delta\n')
    expect(() => migrateDeltaHome({ from: f.from, to: f.to })).toThrow(/conflicting entries/)
    expect(readFileSync(join(f.to, 'sessions', 's1', 'events.jsonl'), 'utf8')).toBe('delta\n')
    expect(readFileSync(join(f.from, 'sessions', 's1', 'events.jsonl'), 'utf8')).toBe('legacy\n')
  })

  it('rejects overlapping source and target paths', () => {
    const f = fixture()
    write(join(f.from, 'a.txt'), 'a\n')
    expect(() => migrateDeltaHome({ from: f.from, to: f.from })).toThrow(/must differ/)
    expect(() => migrateDeltaHome({ from: f.from, to: join(f.from, 'nested') })).toThrow(/target must not be inside source/)
    expect(() => migrateDeltaHome({ from: join(f.from, 'missing'), to: f.to })).toThrow(/does not exist/)
  })
})
