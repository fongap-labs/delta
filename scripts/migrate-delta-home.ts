/**
 * Explicit, non-destructive migration of legacy DSH home data into Delta's own
 * home root. The migration never reads or writes another DSH installation
 * unless the user explicitly names that directory as --from.
 *
 * Usage:
 *   pnpm run migrate:home
 *   pnpm run migrate:home -- --from <legacy-home> --to <delta-home> [--dry-run]
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

/** Resolved options for one explicit home migration. */
export interface MigrateDeltaHomeOptions {
  readonly from: string
  readonly to: string
  readonly dryRun?: boolean
}

/** Outcome of one migration invocation. */
export interface MigrateDeltaHomeResult {
  readonly status: 'migrated' | 'merged' | 'already-migrated' | 'dry-run'
  readonly from: string
  readonly to: string
  readonly copiedFiles: number
  readonly copiedDirectories: number
  readonly skippedFiles: number
  readonly copiedBytes: number
}

interface EntryPlan {
  readonly relativePath: string
  readonly kind: 'directory' | 'file' | 'symlink'
  readonly sourcePath: string
  readonly size: number
  readonly linkTarget?: string
}

/** Resolve the legacy home without reading it; used only for explicit user invocation. */
export function defaultLegacySource(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DSH_HOME
  const selected = configured !== undefined && configured.trim().length > 0 ? configured.trim() : join(homedir(), '.dsh')
  return resolve(expandTilde(selected))
}

/** Resolve the Delta-owned destination, ignoring the legacy DSH_HOME fallback. */
export function defaultMigrationTarget(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DELTA_HOME
  const selected = configured !== undefined && configured.trim().length > 0 ? configured.trim() : join(homedir(), '.delta')
  return resolve(expandTilde(selected))
}

function expandTilde(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

function isInside(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate)
  return path !== '' && !path.startsWith('..') && !isAbsolute(path)
}

function listEntries(root: string): EntryPlan[] {
  const entries: EntryPlan[] = []
  const visit = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const sourcePath = join(directory, name)
      const relativePath = relative(root, sourcePath).replaceAll('\\', '/')
      const stat = lstatSync(sourcePath)
      if (stat.isSymbolicLink()) {
        const linkTarget = readlinkSync(sourcePath)
        entries.push({
          relativePath,
          kind: 'symlink',
          sourcePath,
          size: 0,
          linkTarget,
        })
      } else if (stat.isDirectory()) {
        entries.push({
          relativePath,
          kind: 'directory',
          sourcePath,
          size: 0,
        })
        visit(sourcePath)
      } else if (stat.isFile()) {
        entries.push({
          relativePath,
          kind: 'file',
          sourcePath,
          size: stat.size,
        })
      } else {
        throw new Error(`migrate-delta-home: unsupported filesystem entry: ${relativePath}`)
      }
    }
  }
  visit(root)
  return entries
}

function fileDigest(path: string): string {
  const hash = createHash('sha256')
  hash.update(readFileSync(path))
  return hash.digest('hex')
}

function verifyCopied(sourceRoot: string, destinationRoot: string, entries: readonly EntryPlan[]): void {
  for (const entry of entries) {
    const destination = join(destinationRoot, entry.relativePath)
    const stat = lstatSync(destination)
    if (entry.kind === 'directory') {
      if (!stat.isDirectory()) throw new Error(`migrate-delta-home: verification failed for directory ${entry.relativePath}`)
    } else if (entry.kind === 'symlink') {
      if (!stat.isSymbolicLink() || readlinkSync(destination) !== entry.linkTarget) {
        throw new Error(`migrate-delta-home: verification failed for symlink ${entry.relativePath}`)
      }
    } else {
      if (!stat.isFile() || stat.size !== entry.size || fileDigest(join(sourceRoot, entry.relativePath)) !== fileDigest(destination)) {
        throw new Error(`migrate-delta-home: verification failed for file ${entry.relativePath}`)
      }
    }
  }
}

function copyEntry(sourceRoot: string, destinationRoot: string, entry: EntryPlan): void {
  const destination = join(destinationRoot, entry.relativePath)
  if (entry.kind === 'directory') {
    mkdirSync(destination, { recursive: true })
  } else if (entry.kind === 'symlink') {
    mkdirSync(dirname(destination), { recursive: true })
    symlinkSync(entry.linkTarget ?? '', destination, process.platform === 'win32' ? 'junction' : 'dir')
  } else {
    mkdirSync(dirname(destination), { recursive: true })
    const temporary = `${destination}.delta-migrate-${randomUUID()}`
    try {
      copyFileSync(join(sourceRoot, entry.relativePath), temporary)
      renameSync(temporary, destination)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  }
}

function validatePaths(from: string, to: string): { source: string; target: string } {
  const source = resolve(expandTilde(from))
  const target = resolve(expandTilde(to))
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    throw new Error(`migrate-delta-home: source directory does not exist: ${source}`)
  }
  if (source === target) throw new Error('migrate-delta-home: source and target must differ')
  if (isInside(source, target)) throw new Error('migrate-delta-home: target must not be inside source')
  if (isInside(target, source)) throw new Error('migrate-delta-home: source must not be inside target')
  if (existsSync(target) && !statSync(target).isDirectory()) {
    throw new Error(`migrate-delta-home: target exists and is not a directory: ${target}`)
  }
  return { source, target }
}

/**
 * Migrate a legacy home into Delta's own home. Existing target files are never
 * overwritten; conflicts fail before any target modification. The source tree
 * is only read and is always preserved.
 * @param options - explicit source/target paths and dry-run flag.
 * @returns counts and status of the migration.
 */
export function migrateDeltaHome(options: MigrateDeltaHomeOptions): MigrateDeltaHomeResult {
  const { source, target } = validatePaths(options.from, options.to)
  const entries = listEntries(source)
  const files = entries.filter(entry => entry.kind === 'file')

  if (!existsSync(target)) {
    if (options.dryRun === true) {
      return {
        status: 'dry-run', from: source, to: target,
        copiedFiles: files.length,
        copiedDirectories: entries.filter(entry => entry.kind === 'directory').length,
        skippedFiles: 0,
        copiedBytes: files.reduce((sum, entry) => sum + entry.size, 0),
      }
    }
    mkdirSync(dirname(target), { recursive: true })
    const staging = join(dirname(target), `.${basename(target)}.delta-migrate-${randomUUID()}`)
    try {
      mkdirSync(staging)
      for (const entry of entries) copyEntry(source, staging, entry)
      verifyCopied(source, staging, entries)
      renameSync(staging, target)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      throw error
    }
    return {
      status: 'migrated', from: source, to: target,
      copiedFiles: files.length,
      copiedDirectories: entries.filter(entry => entry.kind === 'directory').length,
      skippedFiles: 0,
      copiedBytes: files.reduce((sum, entry) => sum + entry.size, 0),
    }
  }

  const missing: EntryPlan[] = []
  const conflicts: string[] = []
  let skipped = 0
  for (const entry of entries) {
    const destination = join(target, entry.relativePath)
    if (!existsSync(destination)) {
      missing.push(entry)
      continue
    }
    const destinationStat = lstatSync(destination)
    if (entry.kind === 'directory') {
      if (!destinationStat.isDirectory()) conflicts.push(entry.relativePath)
    } else if (entry.kind === 'symlink') {
      if (!destinationStat.isSymbolicLink() || readlinkSync(destination) !== entry.linkTarget) conflicts.push(entry.relativePath)
      else skipped += 1
    } else if (!destinationStat.isFile() || destinationStat.size !== entry.size
      || fileDigest(join(source, entry.relativePath)) !== fileDigest(destination)) {
      conflicts.push(entry.relativePath)
    } else {
      skipped += 1
    }
  }
  if (conflicts.length > 0) {
    throw new Error(`migrate-delta-home: target contains conflicting entries (source preserved, target unchanged): ${conflicts.slice(0, 5).join(', ')}`)
  }
  const copiedFiles = missing.filter(entry => entry.kind === 'file').length
  const copiedDirectories = entries.filter(entry => entry.kind === 'directory' && !existsSync(join(target, entry.relativePath))).length
  const copiedBytes = missing.reduce((sum, entry) => sum + entry.size, 0)
  if (options.dryRun === true) {
    return { status: 'dry-run', from: source, to: target, copiedFiles, copiedDirectories, skippedFiles: skipped, copiedBytes }
  }
  if (missing.length === 0) {
    return { status: 'already-migrated', from: source, to: target, copiedFiles: 0, copiedDirectories: 0, skippedFiles: skipped, copiedBytes: 0 }
  }
  const created: string[] = []
  const createdDirectories: string[] = []
  try {
    for (const entry of missing) {
      if (entry.kind === 'directory') {
        const destination = join(target, entry.relativePath)
        if (!existsSync(destination)) {
          mkdirSync(destination, { recursive: true })
          createdDirectories.push(destination)
        }
      } else {
        copyEntry(source, target, entry)
        created.push(join(target, entry.relativePath))
      }
    }
    verifyCopied(source, target, missing)
  } catch (error) {
    for (const path of created.reverse()) rmSync(path, { force: true })
    for (const path of createdDirectories.reverse()) {
      try { rmSync(path, { recursive: false, force: true }) } catch (error) {
        void error // Best-effort cleanup of newly created directories only.
      }
    }
    throw error
  }
  return {
    status: skipped > 0 ? 'merged' : 'migrated',
    from: source, to: target, copiedFiles, copiedDirectories, skippedFiles: skipped, copiedBytes,
  }
}

function parseArgs(argv: string[]): { from: string; to: string; dryRun: boolean; help: boolean } {
  let from = defaultLegacySource()
  let to = defaultMigrationTarget()
  let dryRun = false
  let help = false
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--from' || argument === '--to') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error(`${argument} requires a path`)
      if (argument === '--from') from = value
      else to = value
      index += 1
    } else if (argument === '--dry-run') {
      dryRun = true
    } else if (argument === '--help' || argument === '-h') {
      help = true
    } else {
      throw new Error(`unknown argument: ${argument}`)
    }
  }
  return { from, to, dryRun, help }
}

if (import.meta.main) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.help) {
      console.log([
        'Usage: pnpm run migrate:home -- [--from <legacy-home>] [--to <delta-home>] [--dry-run]',
        'Defaults: --from $DSH_HOME or ~/.dsh; --to $DELTA_HOME or ~/.delta',
        'The source tree is preserved and conflicting target files are never overwritten.',
      ].join('\n'))
    } else {
      const result = migrateDeltaHome(options)
      console.log(JSON.stringify(result, null, 2))
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
