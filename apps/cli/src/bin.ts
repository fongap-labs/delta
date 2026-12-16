#!/usr/bin/env node
/**
 * Command-line entry for dsh.
 * @module @deepseek-ai/dsh/bin
 */

/* v8 ignore file -- built-bin acceptance exercises this self-executing dispatch. */

import { readFileSync } from 'node:fs'
import type { RunProfileOptions } from './profile-boot.ts'

/** Installation-owned dependencies supplied by a packaged CLI launcher. */
export type RunCliOptions = Pick<RunProfileOptions, 'packageManager'> & {
  /** Permit plugin commands for Desktop's existing profile; reserved for its installed carrier. */
  manageDesktopProfile?: boolean
  /** Product version shown by the Delta carrier's CLI. */
  deltaReleaseVersion?: string
  /** Public command name; the Delta launcher sets this while the dsh compatibility entry keeps its command. */
  commandName?: 'dsh' | 'delta'
}

const SYNCED_VERSION = new RegExp(
  String.raw`^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)`
  + String.raw`(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`,
  'u',
)

/**
 * Read this CLI package's release version without evaluating the app-boot module graph.
 * Release synchronization binds every application and package manifest to the same version.
 * @returns the synchronized version, or undefined when canonical app-boot validation must decide.
 */
function readSyncedCliVersion(): string | undefined {
  const manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) return undefined
  const version = (manifest as { version?: unknown }).version
  return typeof version === 'string' && SYNCED_VERSION.test(version) ? version : undefined
}

/**
 * Run the public dsh command-line interface.
 * @param options - Package runtime and Desktop profile access supplied by the installation.
 * @returns a promise that settles when the selected command mode finishes.
 */
export async function runCli(options: RunCliOptions = {}): Promise<void> {
  const argv = process.argv.slice(2)
  const { manageDesktopProfile, deltaReleaseVersion, ...profileOptions } = options
  if (deltaReleaseVersion !== undefined) process.env.DELTA_RELEASE_VERSION = deltaReleaseVersion
  let runtimeVersion = deltaReleaseVersion ?? readSyncedCliVersion()
  if (runtimeVersion === undefined) {
    const { getDshRuntimeVersion } = await import('@deepseek-ai/dsh-app-boot')
    runtimeVersion = getDshRuntimeVersion()
  }
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V')) {
    process.stdout.write(`${runtimeVersion}\n`)
    process.exit(0)
  }
  const commandName = options.commandName ?? (process.env.DELTA_CLI_NAME === 'delta' ? 'delta' : 'dsh')
  const { parseDshArgs } = await import('./args.ts')
  const invocation = parseDshArgs(argv, runtimeVersion, manageDesktopProfile, commandName)

  switch (invocation.mode) {
    case 'profile': {
      const [{ runProfile }, { loadLayeredEnv, StartupError }] = await Promise.all([
        import('./profile-boot.ts'),
        import('@deepseek-ai/dsh-app-boot'),
      ])
      try {
        await runProfile({
          environment: loadLayeredEnv('dsh'),
          profile: invocation.profile,
          fromDefaultProfile: invocation.fromDefaultProfile,
          patchFiles: invocation.patches,
          args: invocation.args,
          ...profileOptions,
        })
      } catch (error) {
        if (!(error instanceof StartupError)) throw error
        const [{ resolveDshHome }, { reportStartupFailure }] = await Promise.all([
          import('@deepseek-ai/dsh-home-paths'),
          import('./startup-diagnostics.ts'),
        ])
        await reportStartupFailure(error, { home: resolveDshHome(), version: runtimeVersion, profile: invocation.profile })
        process.exit(1)
      }
      break
    }
    case 'plugin': {
      const { runPlugin } = await import('./plugin.ts')
      process.exit(await runPlugin(invocation.profile, invocation.args, options.packageManager))
      break
    }
    case 'dump-config': {
      const { runDumpConfig } = await import('./dump-config.ts')
      runDumpConfig(
        invocation.profile,
        invocation.defaultOnly,
        invocation.patches,
        invocation.fromDefaultProfile,
      )
      break
    }
    case 'dump-config-schema': {
      const { runDumpConfigSchema } = await import('./dump-config-schema.ts')
      await runDumpConfigSchema(invocation.profile, invocation.patches, invocation.fromDefaultProfile)
      break
    }
    default:
      invocation satisfies never
      throw new Error(`dsh: unhandled invocation mode ${JSON.stringify(invocation)}`)
  }
}

if (import.meta.main) {
  await runCli()
}
