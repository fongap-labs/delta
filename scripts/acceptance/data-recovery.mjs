/**
 * P8 home backup/restore drill.
 *
 * Copies the portable App home, proves that a damaged session file is
 * detected, restores the backup, and proves the session stream and the
 * workspace storage are readable again. No live home is modified: every step
 * runs on a temporary copy.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]
const HOME = join(APP, '..', 'Data', 'Home')

if (!existsSync(HOME)) {
  console.error(`data-recovery: portable home not found at ${HOME}; launch the portable App once or pass --app`)
  process.exit(1)
}

/** Newest compressed session stream under the home. */
function newestSession(home) {
  const stack = [join(home, 'sessions')]
  let newest
  while (stack.length > 0) {
    const dir = stack.pop()
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { stack.push(full); continue }
      if (!entry.name.endsWith('.zstd')) continue
      const info = statSync(full)
      if (newest === undefined || info.mtimeMs > newest.mtimeMs) newest = { path: full, mtimeMs: info.mtimeMs }
    }
  }
  return newest?.path
}

/** Read one session stream: zstd frame plus JSON lines. */
function readSession(path) {
  const text = zstdDecompressSync(readFileSync(path)).toString('utf8')
  const records = text.trim().split('\n').map(line => JSON.parse(line))
  assert.ok(records.length > 0, 'session stream has no records')
  return records.length
}

const root = mkdtempSync(join(tmpdir(), 'delta-recovery-'))
try {
  const live = join(root, 'home')
  const backup = join(root, 'backup')
  cpSync(HOME, live, { recursive: true })
  cpSync(live, backup, { recursive: true })
  console.log('data-recovery: copied the portable home and its backup')

  const session = newestSession(live)
  assert.ok(session !== undefined, 'no compressed session stream found in the home')
  const records = readSession(session)
  console.log(`data-recovery: newest session stream readable (${records} records)`)

  // Damage the copy and prove the damage is detected.
  truncateSync(session, 0)
  assert.throws(() => readSession(session), 'a truncated session stream must not read as valid')
  console.log('data-recovery: truncated session stream is detected')

  // Restore the one damaged file from the backup and prove readability.
  cpSync(join(backup, session.slice(live.length)), session)
  assert.equal(readSession(session), records)
  const workspace = JSON.parse(readFileSync(join(live, 'storages', 'workspace.json'), 'utf8'))
  assert.ok(Array.isArray(workspace.global?.workspaceIds), 'workspace storage is unreadable after restore')
  console.log('data-recovery: restored session stream and workspace storage are readable again')
  console.log('data-recovery ok')
} finally {
  rmSync(root, { recursive: true, force: true })
}
