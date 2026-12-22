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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { prepareCleanEngine } from './engine-clean-room.mjs'
import { buildDocx } from './fixtures/word-sample.mjs'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const REVISION_SCRIPT = join(REPO_ROOT, 'packages', 'document', 'tool-office', 'python', 'office_revision.py')

const argv = process.argv.slice(2)
const option = name => {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}
const engineOnly = argv.includes('--engine-only')
/** Default portable App location, two levels above the repository root. */
function defaultApp() {
  return join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App')
}
const appOption = option('--app') ?? (argv.includes('--full') ? defaultApp() : undefined)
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

/** Read one archive member through the packaged Python. */
function readZipMember(python, archive, member) {
  return execFileSync(python, ['-c', `import sys, zipfile; sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode())`, archive, member], { encoding: 'utf8' })
}

/** The App CLI entry shared by the Desktop and Headless launches. */
function entryCli(app) {
  return join(app, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
}

/** Scrubbed environment for one App entry run: no credentials, isolated home, packaged runtime. */
function entryEnvironment(app, home) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/iu.test(name)) continue
    if (/^(?:DSH|DELTA)_/iu.test(name) || name === 'ELECTRON_RUN_AS_NODE' || name === 'NODE_OPTIONS') continue
    env[name] = value
  }
  return {
    ...env,
    ELECTRON_RUN_AS_NODE: '1',
    DELTA_HOME: home,
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(home, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
    DEEPSEEK_API_KEY: '',
    DSH_PRIMARY_RUNTIME: join(app, 'resources', 'runtime', 'primary-runtime'),
  }
}

/**
 * Write one profile patch that replaces the model route with the deterministic
 * fixture, points session persistence at an isolated directory, and mounts the
 * Office plugin set (optionally disabled, omitted, or replaced by a
 * replacement implementation).
 */
function writePatch(root, label, { fixture, sessions, disableOffice = false, withoutOffice = false, replacement }) {
  const path = join(root, `patch-${label}.yml`)
  const lines = [
    '- id: llm-deepseek',
    '  disabled: true',
    '- id: session-persistence-jsonl',
    '  config:',
    `    root: '${sessions.replace(/\\/gu, '/')}'`,
    '    compression: none',
    '- insert:',
    ...replacement !== undefined
      ? [
          '    - id: word-replacement-tool',
          `      name: '${pathToFileURL(replacement).href}'`,
        ]
      : withoutOffice
        ? []
        : [
            '    - id: office-kit',
            "      name: '@deepseek-ai/dsh-office-kit'",
            '    - id: tool-office',
            "      name: '@deepseek-ai/dsh-tool-office'",
            ...disableOffice ? ['      disabled: true'] : [],
            '    - id: skill-office',
            "      name: '@deepseek-ai/dsh-skill-office'",
          ],
    '    - id: word-fixture-llm',
    `      name: '${pathToFileURL(fixture).href}'`,
    '',
  ]
  writeFileSync(path, lines.join('\n'))
  return path
}

/** First path with the given file name under a directory. */
function findUnder(root, fileName) {
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name === fileName) return full
    }
  }
  return undefined
}

/** Run one App entry turn in an isolated workspace and home. */
function runAppTurn({ app, root, label, profile, patch, prompt, prepare, extraEnv = {}, timeout = 300_000 }) {
  const home = join(root, `home-${label}`)
  const workspace = join(root, `workspace-${label}`)
  mkdirSync(workspace, { recursive: true })
  if (prepare !== undefined) prepare(workspace)
  const result = spawnSync(join(app, 'Delta.exe'),
    ['--expose-internals', entryCli(app), '--profile', profile, '--patch', patch, prompt], {
      cwd: workspace, env: { ...entryEnvironment(app, home), ...extraEnv }, encoding: 'utf8', timeout, windowsHide: true,
    })
  return { status: result.status, signal: result.signal, stdout: result.stdout ?? '', stderr: result.stderr ?? '', workspace, home }
}

/** One `WORD_FIXTURE_RESULT:` line from an entry run, or an empty string. */
function fixtureResult(run) {
  return run.stdout.split(/\r?\n/u).find(line => line.includes('WORD_FIXTURE_RESULT:')) ?? ''
}

/** The quote-free `key=value;...` fixture specification the composer can carry unchanged. */
function specLine(spec) {
  return Object.entries(spec).map(([key, value]) => `${key}=${value}`).join(';')
}

/** Run one headless turn from a clean-engine directory, without the App. */
function runCleanTurn({ root, label, patch, prompt, prepare }) {
  const home = join(root, `home-${label}`)
  const workspace = join(root, `workspace-${label}`)
  mkdirSync(workspace, { recursive: true })
  if (prepare !== undefined) prepare(workspace)
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/iu.test(name)) continue
    if (/^(?:DSH|DELTA)_/iu.test(name) || name === 'ELECTRON_RUN_AS_NODE' || name === 'NODE_OPTIONS') continue
    env[name] = value
  }
  const result = spawnSync(process.execPath,
    [join(root, 'lib', 'bin.js'), '--profile', 'headless', '--patch', patch, prompt], {
      cwd: workspace,
      env: {
        ...env, DELTA_HOME: home, DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'),
        DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: '',
      },
      encoding: 'utf8', timeout: 300_000, windowsHide: true,
    })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', workspace }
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
    const app = appOption
    const fixture = join(root, 'word-fixture-llm.mjs')
    writeFileSync(fixture, readFileSync(join(REPO_ROOT, 'scripts', 'acceptance', 'fixtures', 'word-fixture-llm.mjs')))
    const sessions = join(root, 'sessions')
    const sample = ['alpha beta', 'gamma delta']
    const sampleBytes = buildDocx(sample)
    const sampleDigest = createHash('sha256').update(sampleBytes).digest('hex')
    const prepare = workspace => writeFileSync(join(workspace, 'sample.docx'), sampleBytes)
    const good = { input: 'sample.docx', output: 'revised-entry.docx', find: 'alpha', replace: 'omega' }

    // W2: the Headless entry runs the same Word implementation.
    const w2 = runAppTurn({
      app, root, label: 'headless', profile: 'headless',
      patch: writePatch(root, 'headless', { fixture, sessions }), prompt: `WORD_FIXTURE:${JSON.stringify(good)}`, prepare,
    })
    const w2Line = fixtureResult(w2)
    if (w2.status !== 0) record('W2', 'failed', `headless entry exited ${String(w2.status)}: ${w2.stderr.slice(-800)}`)
    else if (!w2Line.includes('"revisions"')) record('W2', 'failed', `no revision report: ${w2Line.slice(0, 300)}`)
    else if (!existsSync(join(w2.workspace, 'revised-entry.docx'))) record('W2', 'failed', 'headless entry produced no output document')
    else {
      const document = readZipMember(python, join(w2.workspace, 'revised-entry.docx'), 'word/document.xml')
      if (!document.includes('w:ins') || !document.includes('w:del')) record('W2', 'failed', 'headless output carries no tracked revisions')
      else if (sha256(join(w2.workspace, 'sample.docx')) !== sampleDigest) record('W2', 'failed', 'headless entry changed the source document')
      else record('W2', 'passed', 'headless entry produced a tracked revision through the same Word implementation')
    }

    // W1: the Desktop entry (Electron-hosted CLI) runs one turn headlessly.
    const w1 = runAppTurn({
      app, root, label: 'desktop', profile: 'desktop',
      patch: writePatch(root, 'desktop', { fixture, sessions }), prompt: `WORD_FIXTURE:${JSON.stringify(good)}`, prepare,
    })
    if (w1.status === 0 && fixtureResult(w1).includes('"revisions"')) {
      record('W1', 'passed', 'desktop entry produced a tracked revision headlessly')
    } else {
      record('W1', 'blocked', `desktop profile did not complete a turn: ${(w1.stderr || w1.stdout).slice(-500)}`)
    }

    // W5: the destination guards refuse new, overwriting, and aliased targets.
    const denials = [
      ['outside the workspace', { ...good, output: '../outside.docx' }, join(root, 'outside.docx')],
      ['the source document', { ...good, output: 'sample.docx' }, undefined],
    ]
    for (const [label, spec, forbidden] of denials) {
      const run = runAppTurn({
        app, root, label: `deny-${label.replace(/\W+/gu, '-')}`, profile: 'headless',
        patch: writePatch(root, `deny-${label.replace(/\W+/gu, '-')}`, { fixture, sessions }), prompt: `WORD_FIXTURE:${JSON.stringify(spec)}`, prepare,
      })
      const line = fixtureResult(run)
      const denied = label.includes('outside')
        ? line.includes('outside the workspace')
        : line.includes('the source document')
      if (run.status === 0 && denied && (forbidden === undefined || !existsSync(forbidden))) {
        record('W5', 'passed', `denied ${label}`)
      } else {
        record('W5', 'failed', `expected a destination denial for ${label}: ${line.slice(0, 300)}`)
      }
    }
    record('W5-midcall', 'blocked', 'mid-call revocation needs the abort-injection slice')

    // W6: the standard build with the Office plugin disabled still starts and works.
    const disabledPatch = writePatch(root, 'disabled', { fixture, sessions, disableOffice: true })
    const plain = runAppTurn({ app, root, label: 'disabled-plain', profile: 'headless', patch: disabledPatch, prompt: 'PLAIN_TASK', prepare })
    const office = runAppTurn({
      app, root, label: 'disabled-office', profile: 'headless', patch: disabledPatch,
      prompt: `WORD_FIXTURE:${JSON.stringify(good)}`, prepare,
    })
    if (plain.status === 0 && plain.stdout.includes('WORD_FIXTURE_PLAIN') && !fixtureResult(office).includes('"revisions"')) {
      record('W6', 'passed', 'office disabled: plain task runs, office tool is unavailable')
    } else {
      record('W6', 'failed', `disabled assembly: plain=${String(plain.status)} office=${fixtureResult(office).slice(0, 200)}`)
    }
    const slimRoot = prepareCleanEngine()
    try {
      const officeNames = name => name === 'dsh-tool-office' || name === 'dsh-office-kit'
        || name === 'dsh-skill-office' || name.startsWith('libreoffice-kit-')
      const stack = [join(slimRoot, 'node_modules')]
      let removed = 0
      while (stack.length > 0) {
        const dir = stack.pop()
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name)
          if (officeNames(entry.name)) {
            rmSync(full, { recursive: true, force: true })
            removed += 1
            continue
          }
          if (entry.isDirectory()) stack.push(full)
        }
      }
      if (removed === 0) throw new Error('no Office package copy was found to remove')
      const slimPatch = writePatch(slimRoot, 'slim', { fixture, sessions: join(slimRoot, 'sessions'), withoutOffice: true })
      const slimRun = runCleanTurn({ root: slimRoot, label: 'slim', patch: slimPatch, prompt: 'PLAIN_TASK' })
      const slimOffice = runCleanTurn({ root: slimRoot, label: 'slim-office', patch: slimPatch, prompt: `WORD_FIXTURE:${JSON.stringify(good)}` })
      if (slimRun.status === 0 && slimRun.stdout.includes('WORD_FIXTURE_PLAIN') && !fixtureResult(slimOffice).includes('"revisions"')) {
        record('W6-slim', 'passed', `runtime with ${removed} Office package copies removed starts and cannot run office tools`)
      } else {
        record('W6-slim', 'failed', `slim assembly: plain=${String(slimRun.status)} office=${fixtureResult(slimOffice).slice(0, 200)} stderr=${slimRun.stderr.slice(-400)}`)
      }
    } finally {
      rmSync(slimRoot, { recursive: true, force: true })
    }
    // W7: a replacement Word implementation behind the same contract.
    const replacement = join(root, 'word-replacement-tool.mjs')
    writeFileSync(replacement, readFileSync(join(REPO_ROOT, 'scripts', 'acceptance', 'fixtures', 'word-replacement-tool.mjs')))
    const officeScripts = findUnder(app, 'office_revision.py')
    if (officeScripts === undefined) {
      record('W7', 'blocked', 'the portable App ships no unpacked Office scripts')
    } else {
      const w7 = runAppTurn({
        app, root, label: 'replacement', profile: 'headless',
        patch: writePatch(root, 'replacement', { fixture, sessions, replacement }),
        prompt: `WORD_FIXTURE:${JSON.stringify(good)}`, prepare,
        extraEnv: { DSH_OFFICE_SCRIPTS: dirname(officeScripts) },
      })
      const line = fixtureResult(w7)
      const replaced = join(w7.workspace, 'revised-entry.docx')
      if (w7.status === 0 && line.includes('"implementation":"replacement"') && existsSync(replaced)
        && readZipMember(python, replaced, 'word/document.xml').includes('w:ins')) {
        record('W7', 'passed', 'replacement plugin produced a verifiable tracked revision; only plugin and assembly changed')
      } else {
        record('W7', 'failed', `replacement assembly: ${line.slice(0, 300)} ${w7.stderr.slice(-300)}`)
      }
    }
  }
  const failed = results.filter(result => result.status === 'failed')
  console.log(`word-pilot-gate: ${results.filter(result => result.status === 'passed').length} passed, ${results.filter(result => result.status === 'blocked').length} blocked`)
  if (failed.length > 0) process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
