/**
 * W5 mid-call revocation acceptance.
 *
 * Runs a real Office tool call through the portable App's SDK entry, waits
 * until the `office_revise` tool has started on a large document, then
 * requests a graceful shutdown through the SDK client. Passing requires the
 * runtime to exit cleanly, the destination to stay absent, and no staged file
 * to remain in the workspace.
 *
 * Run `pnpm run package:desktop:portable` first. The App defaults to
 * ../../outputs/Delta-v1-win-x64/App.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { prepareCleanEngine, REPO_ROOT } from './engine-clean-room.mjs'
import { buildDocx } from './fixtures/word-sample.mjs'

const argv = process.argv.slice(2)
const appIndex = argv.indexOf('--app')
const APP = appIndex === -1 ? join(REPO_ROOT, '..', '..', 'outputs', 'Delta-v1-win-x64', 'App') : argv[appIndex + 1]

const SDK_CLIENT = join(REPO_ROOT, 'packages', 'sdk', 'client', 'lib', 'index.js')
if (!existsSync(SDK_CLIENT)) throw new Error(`missing ${SDK_CLIENT}; run pnpm run build first`)
const primaryRuntime = join(APP, 'resources', 'runtime', 'primary-runtime')
if (!existsSync(join(primaryRuntime, 'runtime.json'))) {
  throw new Error(`packaged Python runtime not found under ${APP}; run pnpm run package:desktop:portable or pass --app`)
}
const { HarnessClient } = await import(pathToFileURL(SDK_CLIENT).href)

/** Parent environment without credentials or Delta/Harness runtime state. */
function scrubbedEnv() {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/iu.test(name)) continue
    if (/^(?:DSH|DELTA)_/iu.test(name) || name === 'ELECTRON_RUN_AS_NODE' || name === 'NODE_OPTIONS') continue
    env[name] = value
  }
  return env
}

const root = mkdtempSync(join(tmpdir(), 'word-midcall-'))
const clean = prepareCleanEngine()
try {
  const workspace = join(root, 'workspace')
  const home = join(root, 'home')
  mkdirSync(workspace, { recursive: true })
  const fixture = join(root, 'word-fixture-llm.mjs')
  writeFileSync(fixture, readFileSync(join(REPO_ROOT, 'scripts', 'acceptance', 'fixtures', 'word-fixture-llm.mjs')))
  // Large enough that the engine is still working when the shutdown arrives.
  writeFileSync(join(workspace, 'sample.docx'), buildDocx(
    Array.from({ length: 20_000 }, (_, index) => `paragraph ${index} alpha`),
  ))
  const patch = join(root, 'patch.yml')
  writeFileSync(patch, [
    '- id: llm-deepseek',
    '  disabled: true',
    '- insert:',
    '    - id: office-kit',
    "      name: '@deepseek-ai/dsh-office-kit'",
    '    - id: tool-office',
    "      name: '@deepseek-ai/dsh-tool-office'",
    '    - id: skill-office',
    "      name: '@deepseek-ai/dsh-skill-office'",
    '    - id: word-fixture-llm',
    `      name: '${pathToFileURL(fixture).href}'`,
    '',
  ].join('\n'))

  const client = new HarnessClient({
    dshBin: join(clean, 'lib', 'bin.js'),
    profile: 'sdk',
    dshHome: home,
    processCwd: workspace,
    patches: [patch],
    env: { ...scrubbedEnv(), DSH_PRIMARY_RUNTIME: primaryRuntime },
    initializeTimeoutMs: 120_000,
    requestTimeoutMs: 120_000,
  })
  let closed = false
  try {
    const initialized = await client.initialize({ cwd: workspace, provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    console.log(`midcall: initialize ${JSON.stringify(initialized ?? null).slice(0, 160)}`)
    const subscription = client.subscribe()
    const spec = { input: 'sample.docx', output: 'revised.docx', find: 'alpha', replace: 'omega' }
    const specLine = Object.entries(spec).map(([key, value]) => `${key}=${value}`).join(';')
    await client.prompt(undefined, [{ type: 'text', text: `WORD_FIXTURE:${specLine}` }])
    console.log('midcall: prompt queued')

    // Wait until the Office tool has actually started before revoking.
    const deadline = Date.now() + 120_000
    let started = false
    while (!started && Date.now() < deadline) {
      const next = await Promise.race([
        subscription.next(),
        new Promise(resolveWait => setTimeout(() => resolveWait(undefined), 5_000)),
      ])
      if (next === undefined) continue
      if (JSON.stringify(next).includes('office_revise')) started = true
    }
    assert.equal(started, true, 'the office_revise tool never started')

    const shutdownStarted = Date.now()
    await client.close()
    closed = true
    console.log(`midcall: graceful shutdown completed in ${Date.now() - shutdownStarted} ms`)

    assert.equal(existsSync(join(workspace, 'revised.docx')), false, 'the destination was committed after revocation')
    const staged = readdirSync(workspace).filter(name => name.includes('.delta-stage-'))
    assert.deepEqual(staged, [], 'a staged output was left behind')
    console.log('midcall: no destination and no staged file after revocation')
    console.log('midcall-revocation ok')
  } finally {
    if (!closed) await client.close().catch(() => {})
  }
} finally {
  rmSync(root, { recursive: true, force: true })
  rmSync(clean, { recursive: true, force: true })
}
