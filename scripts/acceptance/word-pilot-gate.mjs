/**
 * Word pilot gate.
 *
 * `--engine-only` proves the independent office implementation without
 * Electron or DSH: the packaged Python runtime runs the tracked-change engine
 * on a real DOCX sample and the gate verifies the single JSON reply, the
 * untouched source, the tracked revisions and the output archive.
 *
 * The full W1-W7 dual-entry gate runs when `--app <portable App dir>` is given;
 * it is added by the entry slices and every unimplemented check is reported as
 * blocked, never as passed.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { buildDocx } from './fixtures/word-sample.mjs'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const REVISION_SCRIPT = join(REPO_ROOT, 'packages', 'document', 'tool-office', 'python', 'office_revision.py')

const argv = process.argv.slice(2)
const option = name => {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}
const engineOnly = argv.includes('--engine-only')
const appOption = option('--app')
const runtimeOption = option('--runtime')

/** Standard primary-runtime directory of the desktop target, when the host has one. */
function desktopRuntime() {
  try {
    return join(resolveDesktopTargetBuildPaths().runtime, 'primary-runtime')
  } catch {
    return undefined
  }
}

/** Locate or prepare the packaged Python interpreter. */
function resolvePython() {
  const candidates = []
  if (runtimeOption !== undefined) candidates.push(join(runtimeOption, 'primary-runtime', 'dependencies', 'python', 'python.exe'))
  if (process.env.DSH_PRIMARY_RUNTIME !== undefined) {
    candidates.push(join(process.env.DSH_PRIMARY_RUNTIME, 'primary-runtime', 'dependencies', 'python', 'python.exe'))
  }
  const standard = desktopRuntime()
  if (standard !== undefined) candidates.push(join(standard, 'dependencies', 'python', 'python.exe'))
  if (appOption !== undefined) {
    // Search the portable App for the packaged interpreter without assuming one layout.
    const stack = [appOption]
    while (stack.length > 0) {
      const dir = stack.pop()
      if (!existsSync(dir)) continue
      if (existsSync(join(dir, 'dependencies', 'python', 'python.exe'))) {
        candidates.push(join(dir, 'dependencies', 'python', 'python.exe'))
        break
      }
      for (const entry of subdirectories(dir)) stack.push(join(dir, entry))
    }
  }
  const found = candidates.find(candidate => existsSync(candidate))
  if (found !== undefined) return found
  if (standard === undefined) {
    throw new Error('no packaged Python runtime found and this host has no supported desktop target; pass --runtime <primary runtime dir> or --app <portable App dir>')
  }
  // Prepare the same runtime the desktop flow uses, into its standard directory.
  console.log('word-pilot-gate: preparing the packaged Python runtime')
  const prepared = spawnSync(process.execPath, [
    join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    'scripts/primary-runtime/prepare.ts',
    '--target', resolveDesktopBuildTarget(),
    '--output', resolveDesktopTargetBuildPaths().runtime,
  ], { cwd: REPO_ROOT, stdio: 'inherit' })
  if (prepared.status !== 0) throw new Error(`primary runtime preparation failed (${String(prepared.status)})`)
  const python = join(standard, 'dependencies', 'python', 'python.exe')
  if (!existsSync(python)) throw new Error(`prepared runtime has no interpreter at ${python}`)
  return python
}

/** Subdirectory names of one directory, tolerating unreadable entries. */
function subdirectories(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  } catch {
    return []
  }
}

const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')

const results = []
function record(id, status, detail) {
  results.push({ id, status, detail })
  console.log(`${id} ${status}: ${detail}`)
}

/** Parse one stored ZIP archive's central names through the packaged Python. */
function listZip(python, archive) {
  const run = spawnSync(python, ['-c', 'import sys, zipfile; print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', archive], { encoding: 'utf8' })
  if (run.status !== 0) throw new Error(`zip listing failed: ${run.stderr?.slice(0, 500)}`)
  return run.stdout.trim().split(/\r?\n/u)
}

const root = mkdtempSync(join(tmpdir(), 'word-pilot-gate-'))
try {
  const python = resolvePython()
  record('env', 'passed', `packaged python ${python}`)

  const source = join(root, 'sample.docx')
  writeFileSync(source, buildDocx(['alpha beta', 'gamma delta']))
  const output = join(root, 'revised.docx')
  const sourceDigest = sha256(source)

  const request = JSON.stringify({
    input: source.replace(/\\/gu, '/'),
    output: output.replace(/\\/gu, '/'),
    author: 'Gate',
    operations: [{ op: 'replace', find: 'alpha', replace: 'omega' }],
  })
  const run = spawnSync(python, ['-s', REVISION_SCRIPT], { input: request, encoding: 'utf8', timeout: 120_000 })
  if (run.status !== 0) throw new Error(`revision engine failed (${String(run.status)}): ${run.stderr?.slice(0, 1000)}`)
  const reply = JSON.parse(run.stdout.trim())
  record('W3', 'passed', 'office implementation runs on the packaged interpreter without Electron or DSH')

  const revisions = reply.revisions ?? []
  const hasInsertion = revisions.some(revision => revision.kind === 'insertion' && revision.text === 'omega')
  const hasDeletion = revisions.some(revision => revision.kind === 'deletion' && revision.text === 'alpha')
  if (!hasInsertion || !hasDeletion) throw new Error(`expected tracked alpha->omega revisions, got ${JSON.stringify(revisions)}`)
  record('W4', 'passed', 'engine reply is one JSON object with tracked deletion and insertion')

  if (sha256(source) !== sourceDigest) throw new Error('the source document changed')
  record('source-unchanged', 'passed', 'source digest is identical before and after')

  const names = listZip(python, output)
  for (const required of ['[Content_Types].xml', 'word/document.xml']) {
    if (!names.includes(required)) throw new Error(`output archive misses ${required}`)
  }
  const document = execFileSync(python, ['-c', 'import sys, zipfile; sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode())', output], { encoding: 'utf8' })
  if (!document.includes('w:ins') || !document.includes('w:del')) throw new Error('output document carries no tracked revisions')
  record('output-valid', 'passed', 'output is a DOCX archive carrying w:ins and w:del')

  if (appOption !== undefined && !engineOnly) {
    for (const id of ['W1', 'W2', 'W5', 'W6', 'W7']) record(id, 'blocked', 'dual-entry checks are added by the entry slices')
  }
  const failed = results.filter(result => result.status === 'failed')
  console.log(`word-pilot-gate: ${results.filter(result => result.status === 'passed').length} passed, ${results.filter(result => result.status === 'blocked').length} blocked`)
  if (failed.length > 0) process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
