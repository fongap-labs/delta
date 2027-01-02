import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const verifier = join(repoRoot, 'scripts', 'verify-decoupling-boundaries.mjs')

function runVerifier(root) {
  const result = spawnSync(process.execPath, [verifier, '--root', root], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  })
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

test('decoupling boundary verifier rejects engine imports and global leaks', t => {
  mkdirSync(join(repoRoot, '.work'), { recursive: true })
  const root = mkdtempSync(join(repoRoot, '.work', 'decoupling-boundary-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const uiSource = join(root, 'packages', 'delta-core', 'src')
  const desktopSource = join(root, 'apps', 'desktop', 'resources', 'app')
  mkdirSync(uiSource, { recursive: true })
  mkdirSync(desktopSource, { recursive: true })
  const uiFile = join(uiSource, 'app.tsx')
  const desktopFile = join(desktopSource, 'main.tsx')
  writeFileSync(uiFile, 'export const title = "Delta"\n')
  writeFileSync(desktopFile, 'export const entry = true\n')

  const clean = runVerifier(root)
  assert.equal(clean.status, 0, clean.output)
  assert.equal(JSON.parse(clean.output).status, 'PASS')

  writeFileSync(uiFile, 'import type {} from "@deepseek-ai/dsh-session"\nexport const title = "Delta"\n')
  const dependencyLeak = runVerifier(root)
  assert.equal(dependencyLeak.status, 1, dependencyLeak.output)
  const dependencyProblems = JSON.parse(dependencyLeak.output).problems
  assert.ok(dependencyProblems.some(problem =>
    problem.includes('packages/delta-core/src/app.tsx') && problem.includes('@deepseek-ai/')))
  writeFileSync(uiFile, 'export const title = "Delta"\n')

  const typedFile = join(uiSource, 'contract.mts')
  writeFileSync(typedFile, 'import type {} from "@deepseek-ai/dsh-session"\n')
  const typedLeak = runVerifier(root)
  assert.equal(typedLeak.status, 1)
  assert.ok(JSON.parse(typedLeak.output).problems.some(problem => problem.includes('src/contract.mts')))
  writeFileSync(typedFile, 'export type SessionId = string\n')

  writeFileSync(desktopFile, 'const host = window.dshDesktop\nexport const entry = host\n')
  const globalLeak = runVerifier(root)
  assert.equal(globalLeak.status, 1, globalLeak.output)
  assert.ok(JSON.parse(globalLeak.output).problems.some(problem =>
    problem.includes('apps/desktop/resources/app/main.tsx') && problem.includes('dshDesktop')))
  writeFileSync(desktopFile, 'const boot = window.__DSH_BOOT__\nexport const entry = boot\n')
  const bootLeak = runVerifier(root)
  assert.equal(bootLeak.status, 1, bootLeak.output)
  assert.ok(JSON.parse(bootLeak.output).problems.some(problem =>
    problem.includes('apps/desktop/resources/app/main.tsx') && problem.includes('__DSH_BOOT__')))
  writeFileSync(desktopFile, 'export const entry = true\n')
  const kernel = join(root, 'packages/delta-adapter-dsh/src')
  const host = join(root, 'packages/delta-ui-host/src')
  mkdirSync(kernel, { recursive: true })
  mkdirSync(host, { recursive: true })
  writeFileSync(join(kernel, 'index.mts'), "import '../../delta-ui-host/src/index.mjs'\n")
  assert.equal(runVerifier(root).status, 1)
  writeFileSync(join(kernel, 'index.mts'), 'export const kernel = true\n')
  writeFileSync(join(host, 'index.mts'), "import '../../delta-adapter-dsh/src/process.mjs'\n")
  assert.equal(runVerifier(root).status, 1)
  writeFileSync(join(host, 'index.mts'), 'export const ui = true\n')
  assert.equal(runVerifier(root).status, 0)
  mkdirSync(join(desktopSource, 'ui-dist'))
  writeFileSync(join(desktopSource, 'ui-dist', 'index.html'), '<main/>')
  assert.equal(runVerifier(root).status, 1)
})
