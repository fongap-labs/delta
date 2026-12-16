import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENTS_HOME_DIR_NAME,
  DEFAULT_AGENTS_HOME_DISPLAY,
  DEFAULT_DELTA_HOME_DISPLAY,
  DEFAULT_DSH_HOME_DISPLAY,
  DELTA_HOME_DIR_NAME,
  DELTA_HOME_ENV,
  DSH_HOME_DIR_NAME,
  DSH_HOME_ENV,
  agentsHomeDisplay,
  canonicalizeWatchPath,
  defaultAgentsHome,
  defaultDeltaHome,
  defaultDshHome,
  dshCachePath,
  dshHomeDisplay,
  dshHomePath,
  dshPath,
  expandHomePath,
  resolveAgentsHome,
  resolveDeltaHome,
  resolveDshHome,
} from '@deepseek-ai/dsh-home-paths'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('delta path helpers', () => {
  it('owns the independent Delta home and retains the legacy DSH migration name', () => {
    expect(DELTA_HOME_DIR_NAME).toBe('.delta')
    expect(DEFAULT_DELTA_HOME_DISPLAY).toBe('~/.delta')
    expect(defaultDeltaHome()).toBe(join(homedir(), '.delta'))
    expect(defaultDshHome()).toBe(defaultDeltaHome())
    expect(DSH_HOME_DIR_NAME).toBe('.dsh')
    expect(DEFAULT_DSH_HOME_DISPLAY).toBe('~/.dsh')
  })

  it('expands tilde paths without changing non-tilde paths', () => {
    expect(expandHomePath('~')).toBe(homedir())
    expect(expandHomePath('~/.delta')).toBe(join(homedir(), '.delta'))
    expect(expandHomePath('~\\.delta')).toBe(join(homedir(), '.delta'))
    expect(expandHomePath('/tmp/.delta')).toBe('/tmp/.delta')
    expect(expandHomePath('~other/.delta')).toBe('~other/.delta')
  })

  it('resolves explicit path before DELTA_HOME, legacy DSH_HOME and the default', () => {
    const deltaHome = join(homedir(), 'env-delta')
    const legacyHome = join(homedir(), 'env-dsh')

    expect(resolveDeltaHome('/tmp/explicit-delta', { DELTA_HOME: '~/env-delta', DSH_HOME: '~/env-dsh' }))
      .toBe(resolve('/tmp/explicit-delta'))
    expect(resolveDeltaHome(undefined, { DELTA_HOME: '~/env-delta', DSH_HOME: '~/env-dsh' })).toBe(deltaHome)
    expect(resolveDeltaHome(undefined, { DSH_HOME: '~/env-dsh' })).toBe(legacyHome)
    expect(resolveDeltaHome(undefined, {})).toBe(defaultDeltaHome())
    expect(resolveDshHome(undefined, { DSH_HOME: '~/env-dsh' })).toBe(legacyHome)
  })

  it('treats empty or whitespace-only overrides as unset', () => {
    expect(resolveDeltaHome(undefined, { DELTA_HOME: '', DSH_HOME: '' })).toBe(defaultDeltaHome())
    expect(resolveDeltaHome(undefined, { DELTA_HOME: '   ', DSH_HOME: '' })).toBe(defaultDeltaHome())
    expect(resolveDeltaHome(undefined, { DELTA_HOME: '', DSH_HOME: '   ' })).toBe(defaultDeltaHome())
  })

  it('joins child segments onto the resolved Delta home', () => {
    vi.stubEnv('DELTA_HOME', '~/env-delta')
    expect(dshHomePath()).toBe(join(homedir(), 'env-delta'))
    expect(dshHomePath('storages', 'cache')).toBe(join(homedir(), 'env-delta', 'storages', 'cache'))
  })

  it('labels a resolved home by whether it is the default root and which override supplied it', () => {
    expect(dshHomeDisplay(resolve(defaultDeltaHome()), {})).toBe('~/.delta')
    expect(dshHomeDisplay(join(homedir(), 'env-delta'), { [DELTA_HOME_ENV]: '~/env-delta' })).toBe('$DELTA_HOME')
    expect(dshHomeDisplay(join(homedir(), 'env-dsh'), { [DSH_HOME_ENV]: '~/env-dsh' })).toBe('$DSH_HOME')
  })

  it('owns the shared default agents home directory name', () => {
    expect(AGENTS_HOME_DIR_NAME).toBe('.agents')
    expect(DEFAULT_AGENTS_HOME_DISPLAY).toBe('~/.agents')
    expect(defaultAgentsHome()).toBe(join(homedir(), '.agents'))
  })

  it('resolves an explicit agents home before DSH_AGENTS_HOME and the default', () => {
    const envHome = join(homedir(), 'env-agents')

    expect(resolveAgentsHome('/tmp/explicit-agents', { DSH_AGENTS_HOME: '~/env-agents' })).toBe(resolve('/tmp/explicit-agents'))
    expect(resolveAgentsHome(undefined, { DSH_AGENTS_HOME: '~/env-agents' })).toBe(envHome)
    expect(resolveAgentsHome(undefined, {})).toBe(defaultAgentsHome())
  })

  it('treats an empty or whitespace-only DSH_AGENTS_HOME as unset', () => {
    expect(resolveAgentsHome(undefined, { DSH_AGENTS_HOME: '' })).toBe(defaultAgentsHome())
    expect(resolveAgentsHome(undefined, { DSH_AGENTS_HOME: '   ' })).toBe(defaultAgentsHome())
  })

  it('labels a resolved agents home by whether it is the default root', () => {
    expect(agentsHomeDisplay(resolve(defaultAgentsHome()), {})).toBe('~/.agents')
    expect(agentsHomeDisplay('/some/other/root')).toBe('$DSH_AGENTS_HOME')
  })

  it.each([
    [undefined, join(homedir(), '.delta')],
    ['', join(homedir(), '.delta')],
    ['   ', join(homedir(), '.delta')],
    ['~/env-delta', join(homedir(), 'env-delta')],
    ['./relative-delta', resolve('./relative-delta')],
  ] as const)('resolves cache paths with DELTA_HOME=%j', (home, expectedHome) => {
    vi.stubEnv('DELTA_HOME', home)
    try {
      expect(dshCachePath()).toBe(join(expectedHome, 'cache'))
      expect(dshCachePath('models', 'index.json')).toBe(join(expectedHome, 'cache', 'models', 'index.json'))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('still resolves an explicit legacy DSH_HOME override', () => {
    vi.stubEnv('DSH_HOME', '~/env-dsh')
    try {
      expect(dshCachePath()).toBe(join(homedir(), 'env-dsh', 'cache'))
      expect(dshHomePath('sessions')).toBe(join(homedir(), 'env-dsh', 'sessions'))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('resolves configured cache homes before the environment', () => {
    vi.stubEnv('DELTA_HOME', '~/env-delta')
    try {
      expect(dshCachePath({ dshHome: '~/explicit-delta' })).toBe(join(homedir(), 'explicit-delta', 'cache'))
      expect(dshCachePath({ dshHome: './explicit-delta' }, 'attachments', 'request-images'))
        .toBe(resolve('./explicit-delta/cache/attachments/request-images'))
      expect(dshCachePath({}, 'attachments')).toBe(join(homedir(), 'env-delta', 'cache', 'attachments'))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    [undefined, join(homedir(), '.delta')],
    ['', join(homedir(), '.delta')],
    ['~/env-delta', join(homedir(), 'env-delta')],
    ['./relative-delta', resolve('./relative-delta')],
  ] as const)('resolves category paths with DELTA_HOME=%j', (home, expectedHome) => {
    vi.stubEnv('DELTA_HOME', home)
    for (const category of ['config', 'data', 'state', 'cache', 'backup'] as const) {
      expect(dshPath(category)).toBe(join(expectedHome, category))
      expect(dshPath(category, 'owner', 'file.json')).toBe(join(expectedHome, category, 'owner', 'file.json'))
    }
  })

  it('resolves a configured category home before the environment', () => {
    vi.stubEnv('DELTA_HOME', '~/env-delta')
    expect(dshPath({ category: 'state', dshHome: '~/explicit-delta' }, 'logs')).toBe(join(homedir(), 'explicit-delta', 'state', 'logs'))
    expect(dshPath({ category: 'data', dshHome: undefined })).toBe(join(homedir(), 'env-delta', 'data'))
  })

  it('canonicalizes a watcher ancestor while preserving a missing suffix', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-watch-path-'))
    const target = join(root, 'target')
    const alias = join(root, 'alias')
    try {
      await mkdir(target)
      await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
      await expect(canonicalizeWatchPath(alias)).resolves.toBe(await realpath(target))
      await expect(canonicalizeWatchPath(join(alias, 'later', 'config.yml'))).resolves.toBe(
        join(await realpath(target), 'later', 'config.yml'),
      )
      const file = join(root, 'file')
      await writeFile(file, 'not a directory')
      await expect(canonicalizeWatchPath(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
