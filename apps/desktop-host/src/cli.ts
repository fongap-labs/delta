/** Public dsh commands using the immutable runtime carried by the Desktop installation. */

import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { runCli } from '@deepseek-ai/dsh/lib/bin.js'

/**
 * Locate the archive containing a packaged runtime.
 * @param runtimeDir - Prepared or ASAR-contained runtime directory.
 * @returns Parent archive path, or undefined for a prepared directory.
 */
export function runtimeArchivePath(runtimeDir: string): string | undefined {
  const parent = dirname(runtimeDir)
  return basename(parent) === 'app.asar' ? parent : undefined
}

export async function readDeltaReleaseVersion(archivePath: string | undefined): Promise<string | undefined> {
  if (archivePath === undefined) return undefined
  const manifest = JSON.parse(await readFile(join(archivePath, 'package.json'), 'utf8')) as { deltaReleaseVersion?: unknown }
  return typeof manifest.deltaReleaseVersion === 'string' ? manifest.deltaReleaseVersion : undefined
}

/**
 * Run the ordinary CLI with Desktop's bundled package manager and reserved-profile plugin access.
 * @param supportDir - Physical Desktop runtime directory containing the primary-runtime payload and Node launchers.
 * @returns Completion of the selected CLI command; profile plugins own their process lifetime.
 */
export async function runDesktopCli(supportDir: string, deltaReleaseVersion?: string): Promise<void> {
  await runCli({
    manageDesktopProfile: true,
    ...(deltaReleaseVersion === undefined ? {} : { deltaReleaseVersion }),
    packageManager: {
      command: process.execPath,
      args: ['--expose-internals', join(supportDir, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
        PATH: `${join(supportDir, 'bin')}${delimiter}${process.env.PATH ?? ''}`,
      },
    },
  })
}

if (import.meta.main) {
  if (process.platform === 'win32') {
    const { installWindowsCliSignals } = await import('./windows-cli-signals.ts')
    await installWindowsCliSignals()
  }
  const runtimeDir = resolve(import.meta.dirname, '../../../..')
  const archivePath = runtimeArchivePath(runtimeDir)
  await runDesktopCli(
    join(dirname(archivePath ?? runtimeDir), 'runtime'),
    await readDeltaReleaseVersion(archivePath),
  )
}
