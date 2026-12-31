import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./check-dsh-bundle.mjs', import.meta.url))

function check(files, expected, message) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-bundle-'))
  try {
    for (const [name, content] of Object.entries(files)) {
      const path = join(root, name)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, content)
    }
    const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
    assert.equal(result.status, expected, result.stderr)
    if (message) assert.match(result.stderr, message)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const validBundle = {
  name: '@demo/bundle',
  version: '1.0.0',
  engines: { dsh: '>=0.4.0' },
  dsh: { bundle: { patch: './patch.js' } },
}

test('valid dsh.bundle passes', () =>
  check({ 'package.json': JSON.stringify(validBundle), 'patch.js': 'export default {}' }, 0))

test('missing patch file is rejected', () =>
  check({ 'package.json': JSON.stringify(validBundle) }, 1, /DSH_BUNDLE_PATCH_NOT_FOUND/))

test('invalid patch type is rejected', () =>
  check({ 'package.json': JSON.stringify({ ...validBundle, dsh: { bundle: { patch: 42 } } }) }, 1, /DSH_BUNDLE_INVALID_PATCH/))

test('private bundle is rejected', () =>
  check({ 'package.json': JSON.stringify({ ...validBundle, private: true }), 'patch.js': '' }, 1, /DSH_BUNDLE_PRIVATE/))

test('bundle without DSH compatibility is rejected', () =>
  check({ 'package.json': JSON.stringify({ ...validBundle, engines: {} }), 'patch.js': '' }, 1, /DSH_BUNDLE_MISSING_DSH_COMPATIBILITY/))

test('non-bundle packages are ignored', () =>
  check({ 'package.json': JSON.stringify({ name: 'plain', version: '1.0.0' }) }, 0))
