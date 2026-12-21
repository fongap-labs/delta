/**
 * P6 entry reuse acceptance.
 *
 * Headless (CLI), Web (Docker), SDK and ACP entries must compose one engine
 * core: every entry's default profile tree is dumped from the portable App and
 * the shared plugin ids must cover the core service set. Entry-specific rows
 * (client UI, transport) are expected and reported. Standard A2A is absent from
 * the repository and recorded as a follow-up need, never claimed here.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]
const CLI = join(APP, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
const ENTRIES = ['headless', 'web', 'sdk', 'acp']
const CORE = ['session', 'tools', 'llm', 'agent', 'agent-loop', 'system-prompt', 'working-directory',
  'storage', 'skill', 'authorization', 'approval', 'permission']

if (!existsSync(join(APP, 'Delta.exe'))) {
  console.error(`entry-reuse: portable App not found at ${APP}; run pnpm run package:desktop:portable or pass --app`)
  process.exit(1)
}

/** Plugin ids of one entry's default profile tree. */
function profileIds(profile) {
  const result = spawnSync(join(APP, 'Delta.exe'), ['--expose-internals', CLI, '--profile', profile, '--dump-default-config'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 300_000,
    windowsHide: true,
  })
  if (result.status !== 0) throw new Error(`dumping ${profile} failed (${String(result.status)}): ${(result.stderr ?? '').slice(-800)}`)
  const ids = new Set((result.stdout ?? '').split(/\r?\n/u)
    .filter(line => /^\s*- id: /u.test(line))
    .map(line => line.replace(/.*- id: /u, '').trim()))
  if (ids.size === 0) throw new Error(`dumping ${profile} produced no plugin rows`)
  return ids
}

const entries = ENTRIES.map(name => [name, profileIds(name)])
const shared = [...entries[0][1]].filter(id => entries.every(([, set]) => set.has(id)))
const missing = CORE.filter(id => !shared.includes(id))
for (const [name, ids] of entries) console.log(`entry-reuse: ${name} rows=${new Set(ids).size}`)
console.log(`entry-reuse: shared=${shared.length} core-missing=${missing.length === 0 ? 'none' : missing.join(',')}`)
if (missing.length > 0) {
  console.error(`entry-reuse: entries do not share the core services: ${missing.join(', ')}`)
  process.exit(1)
}
console.log('entry-reuse: all entries compose one engine core (standard A2A remains absent and is a follow-up)')
