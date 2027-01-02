import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('standalone backend reports a kernel failure after readiness without loading UI', t => {
  const root = mkdtempSync(join(process.cwd(), '.work/backend-cli-exit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const runtime = join(root, 'runtime')
  mkdirSync(join(runtime, 'lib'), { recursive: true })
  writeFileSync(join(runtime, 'lib/bin.js'), "process.stdout.write('delta kernel: http://127.0.0.1:4321/\\n'); setTimeout(() => process.exit(7), 100)\n")
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/backend-main.mjs', import.meta.url)), '--runtime', runtime, '--data', join(root, 'Data')], {
    cwd: root, encoding: 'utf8', timeout: 10_000, windowsHide: true,
  })
  assert.equal(result.status, 7, result.stderr)
  assert.match(result.stdout, /Delta kernel: http:\/\/127\.0\.0\.1:4321\//)
})
