import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPortableCliLauncher } from '../scripts/portable-cli-launcher.ts'
import { DESKTOP_HOST_RUNTIME_FILES, DESKTOP_PACKAGES_DIR } from '../src/core-package-set.ts'
import {
  assertDesktopHostPackageFiles,
  prepareDesktopPackageSet,
  planMissingDesktopPacks,
  selectDesktopPackageClosure,
  type PackedDesktopPackage,
} from '../scripts/prepare-package-set.ts'

function packed(name: string, manifest: Record<string, unknown> = {}): PackedDesktopPackage {
  return { tarball: `${name}.tgz`, manifest: { name, version: '1.0.0', ...manifest } }
}

describe('desktop package-set selection', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not select a packaging target when imported as a library', async () => {
    vi.stubEnv('DSH_DESKTOP_TARGET_PLATFORM', 'linux')
    vi.stubEnv('DSH_DESKTOP_TARGET_ARCH', 'x64')
    vi.resetModules()
    await expect(import('../scripts/prepare-package-set.ts')).resolves.toHaveProperty('prepareDesktopPackageSet')
  })

  it('includes only the available internal production closure', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', {
        dependencies: { '@deepseek-ai/dsh-base': '^1.0.0', external: '^2.0.0' },
        optionalDependencies: { '@deepseek-ai/platform-package': '1.0.0', '@deepseek-ai/missing-platform': '1.0.0' },
      })],
      ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host', {
        dependencies: { '@deepseek-ai/dsh': '^1.0.0' },
      })],
      ['@deepseek-ai/dsh-base', packed('@deepseek-ai/dsh-base', {
        peerDependencies: { '@deepseek-ai/cordis': '^1.0.0' },
      })],
      ['@deepseek-ai/cordis', packed('@deepseek-ai/cordis')],
      ['@deepseek-ai/platform-package', packed('@deepseek-ai/platform-package')],
      ['@deepseek-ai/unused', packed('@deepseek-ai/unused')],
    ])
    expect(selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' }).map(entry => entry.manifest.name)).toEqual([
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh',
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-desktop-host',
      '@deepseek-ai/platform-package',
    ])
  })

  it.each([
    '@deepseek-ai/dsh-base', '@deepseek-ai/cordis', '@deepseek-ai/node-addon-system',
  ])('rejects required prepared package %s absent from the packed release inputs', (dependency) => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', {
        dependencies: { [dependency]: '^1.0.0' },
      })],
      ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host', {
        dependencies: { '@deepseek-ai/dsh': '^1.0.0' },
      })],
    ])
    expect(() => selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' })).toThrow(/unpacked package/u)
    expect(() => selectDesktopPackageClosure(new Map([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh')],
    ]), { platform: 'win32', arch: 'x64' })).toThrow(/omit @deepseek-ai\/dsh-desktop-host/u)
  })

  it('leaves independently published Office packages to npm resolution', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', {
        dependencies: {
          '@deepseek-ai/libreoffice-kit': '0.0.1',
          '@deepseek-ai/libreoffice-kit-wasm': '0.0.1',
        },
      })],
      ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host')],
    ])
    expect(selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' }).map(entry => entry.manifest.name)).toEqual([
      '@deepseek-ai/dsh', '@deepseek-ai/dsh-desktop-host',
    ])
  })

  it('requires both Desktop Host and public CLI entries', () => {
    const files = [
      'package/lib/index.js',
      'package/lib/cli.js',
    ]
    expect(() => {
      assertDesktopHostPackageFiles(files)
    }).not.toThrow()
    expect(() => {
      assertDesktopHostPackageFiles(files.slice(1))
    }).toThrow(/lib\/index\.js/u)
    expect(() => { assertDesktopHostPackageFiles(files.slice(0, 1)) }).toThrow(/lib\/cli\.js/u)
  })
})

const macProvider = '@fixture/macos-helper'
const desktopFeature = '@fixture/desktop-feature'
const desktopFeatureRuntime = '@fixture/desktop-feature-runtime'
const targetManifests = () => new Map<string, PackedDesktopPackage>([
  ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', { dependencies: { [desktopFeature]: '1.0.0' } })],
  ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host')],
  [desktopFeature, packed(desktopFeature, {
    optionalDependencies: { [macProvider]: '1.0.0' }, dependencies: { [desktopFeatureRuntime]: '1.0.0' },
  })],
  [desktopFeatureRuntime, packed(desktopFeatureRuntime)],
  [macProvider, packed(macProvider, { os: ['darwin'] })],
])

it.each([
  ['darwin', 'arm64', true], ['darwin', 'x64', true], ['win32', 'x64', false],
] as const)('selects an optional platform runtime for target %s/%s independently of the host', (platform, arch, included) => {
  const selected = selectDesktopPackageClosure(targetManifests(), { platform, arch }).map(entry => entry.manifest.name)
  expect(selected.includes(macProvider)).toBe(included)
  expect(selected).toContain(desktopFeatureRuntime)
  expect(selected).toContain(desktopFeature)
})

it.each([
  [{ cpu: ['arm64'] }, false], [{ os: ['!win32'] }, false], [{ os: ['!linux'] }, true],
  [{ os: [] }, true], [{ os: ['any'] }, true], [{ os: ['any', '!win32'] }, false],
  [{ cpu: ['x64'] }, true],
])('honors optional package platform constraints %j', (constraints, included) => {
  const packages = targetManifests()
  packages.set(macProvider, packed(macProvider, constraints))
  expect(selectDesktopPackageClosure(packages, { platform: 'win32', arch: 'x64' })
    .some(entry => entry.manifest.name === macProvider)).toBe(included)
})

it.each([{ os: 'darwin' }, { cpu: [42] }])('rejects malformed platform constraints %j', (constraints) => {
  const packages = targetManifests()
  packages.set(macProvider, packed(macProvider, constraints))
  expect(() => selectDesktopPackageClosure(packages, { platform: 'win32', arch: 'x64' })).toThrow(/has invalid/u)
})

it('copies only target-compatible package tarballs', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-platform-packages-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const inputs = join(root, 'inputs')
  mkdirSync(inputs)
  for (const [name, entry] of targetManifests()) {
    const stem = name.replace(/^@[^/]+\//u, '')
    const folder = join(root, stem, 'package')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify(entry.manifest))
    if (name === '@deepseek-ai/dsh-desktop-host') {
      for (const file of DESKTOP_HOST_RUNTIME_FILES) {
        mkdirSync(join(folder, file, '..'), { recursive: true })
        writeFileSync(join(folder, file), '')
      }
    }
    execFileSync('tar', ['-czf', join(inputs, `${stem}.tgz`), '-C', join(folder, '..'), 'package'])
  }
  const output = join(root, 'output')
  prepareDesktopPackageSet([inputs], output, { platform: 'win32', arch: 'x64' })
  expect(readdirSync(join(output, DESKTOP_PACKAGES_DIR))).not.toContain('macos-helper.tgz')
  prepareDesktopPackageSet([inputs], output, { platform: 'darwin', arch: 'arm64' })
  expect(readFileSync(join(output, DESKTOP_PACKAGES_DIR, 'macos-helper.tgz')))
    .toEqual(readFileSync(join(inputs, 'macos-helper.tgz')))
})

it('plans all missing Delta runtime plugins and the private Desktop Host from the actual workspace', () => {
  const plan = planMissingDesktopPacks(new Map(), { platform: 'win32', arch: 'x64' })
  const names = plan.map(entry => entry.manifest.name)
  for (const name of ['@deepseek-ai/dsh-desktop-host', '@delta/browser-use', '@delta/computer-use',
    '@delta/forge', '@delta/worktree']) expect(names).toContain(name)
  expect(names).not.toContain('@deepseek-ai/node-addon-system-darwin-arm64')
  expect(names).not.toContain('@deepseek-ai/node-addon-system-linux-x64')
})

it('automatically discovers a new transitive private package and aggregates missing required edges', () => {
  const cli = packed('@deepseek-ai/dsh', { dependencies: { '@delta/new-plugin': '1.0.0', '@delta/other': '1.0.0' } })
  const host = packed('@deepseek-ai/dsh-desktop-host')
  const available = new Map([[String(cli.manifest.name), cli], [String(host.manifest.name), host]])
  const workspace = new Map([
    ['@delta/new-plugin', { directory: 'plugin', manifest: { name: '@delta/new-plugin', dependencies: { '@delta/helper': 'workspace:*' } } }],
    ['@delta/helper', { directory: 'helper', manifest: { name: '@delta/helper' } }],
    ['@delta/other', { directory: 'other', manifest: { name: '@delta/other' } }],
  ])
  const target = { platform: 'win32', arch: 'x64' } as const
  expect(planMissingDesktopPacks(available, target, workspace).map(entry => entry.manifest.name))
    .toEqual(['@delta/helper', '@delta/new-plugin', '@delta/other'])
  expect(() => selectDesktopPackageClosure(available, target, workspace)).toThrow(/new-plugin.*other/u)
})

it('builds portable artifacts without repeating primary runtime preparation', () => {
  const portable = readFileSync(new URL('../scripts/package-delta-portable.mjs', import.meta.url), 'utf8')
  expect(portable).toContain("writeFileSync(join(otherOutput, 'VERSION.json')")
  expect(portable).toContain('sourceCommit,')
  expect(portable).toContain('sourceDirty:')
  expect(portable).toContain("platform: 'win32-x64'")
  expect(portable).not.toContain('harnessSource')
  const runtime = readFileSync(new URL('../scripts/prepare-runtime.ts', import.meta.url), 'utf8')
  expect(portable).toContain("['scripts/build.ts', '--profile', 'local', '--scope', 'artifacts']")
  expect(portable).not.toContain("'apps/desktop/scripts/prepare-primary-runtime.ts'")
  expect(portable.match(/'apps\/desktop\/scripts\/prepare-runtime\.ts'/gu)).toHaveLength(1)
  expect(runtime).toContain('rmSync(RUNTIME_ROOT, { recursive: true, force: true })')
  expect(runtime).toContain('Promise.allSettled([prepareElectron(target), preparePrimary()])')
  expect(runtime).toContain('preparePrimaryRuntime({ deferSmoke:')
})

it('stages the centrally assembled portable layout with configured names', () => {
  const release = readFileSync(new URL('../scripts/build-delta-release.ps1', import.meta.url), 'utf8')
  expect(release).toContain("$packageManager -notmatch '^pnpm@(\\d+\\.\\d+\\.\\d+)$'")
  expect(release).toContain('$pnpmVersion -cne $expectedPnpm')
  expect(release).toContain('& npm.cmd install --global "pnpm@$expectedPnpm"')
  expect(release).toContain('(& pnpm.cmd --version | Out-String).Trim() -cne $expectedPnpm')
  expect(release).toContain('& pnpm.cmd install --frozen-lockfile')
  expect(release).toContain('& pnpm.cmd run package:desktop:portable')
  expect(release).toContain("Join-Path $output '.packaging'")
  expect(release).toContain("@{ app = 'App'; other = 'Other'; launcher = $env:AW_PACKAGE_LAUNCHER; output = $env:AW_PACKAGE_ARCHIVE }")
  expect(release).not.toContain('$sevenZip')
  const portable = readFileSync(new URL('../scripts/package-delta-portable.mjs', import.meta.url), 'utf8')
  expect(portable).toContain('join(electronBuilderOutput, executableName)')
  expect(portable).toContain('cpSync(electronBuilderOutput, appOutput, { recursive: true })')
  expect(portable).toContain("rmSync(join(appOutput, 'debug.log'), { force: true })")
  expect(portable).toContain('AW_PACKAGE_LAUNCHER')
  expect(portable).toContain('AW_PACKAGE_EXECUTABLE')
  expect(portable).toContain('AW_PACKAGE_CLI')
  expect(portable).toContain('createPortableCliLauncher(executableName, commandName)')
  expect(createPortableCliLauncher('Delta.exe', 'delta')).toContain('"%~dp0Delta.exe" --expose-internals')
  const verifier = readFileSync(new URL('../scripts/verify-delta-release.mjs', import.meta.url), 'utf8')
  expect(verifier).toContain('process.env.RELEASE_EXTRACTED_DIR')
  expect(verifier).not.toContain('AW_PACKAGE_PRODUCTROOT')
  expect(verifier).toContain('`App/${executableName}`')
  expect(verifier).toContain('path === launcherName')
  expect(verifier).toContain("existsSync(join(directory, 'App/debug.log'))")
  expect(verifier.indexOf('Checksum mismatch')).toBeGreaterThan(-1)
  expect(verifier.indexOf('Checksum mismatch')).toBeLessThan(verifier.indexOf("'--version'"))
  expect(verifier).not.toContain('extractionRoot')
  expect(verifier).not.toContain('tar.exe')
  expect(verifier).not.toContain('7z.exe')
})

it('uses bounded family pack concurrency and retains both validation entrypoints', () => {
  const portable = readFileSync(new URL('../scripts/package-delta-portable.mjs', import.meta.url), 'utf8')
  expect(portable).toContain('Math.max(1, Math.min(4, availableParallelism()))')
  expect(portable).toContain("'apps/desktop/scripts/pack-local-packages.ts', '--out', paths.packedDsh,")
  expect(portable).toContain("'scripts/release/pack.ts', '--family', 'vendor', '--out', paths.packedVendor,")
  expect(portable.match(/'--concurrency', packConcurrency\]/gu)).toHaveLength(2)
  expect(portable).toContain("repositoryRoot, 'package-dsh-pack'")
  expect(portable).toContain("repositoryRoot, 'package-vendor-pack'")
})
