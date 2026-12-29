import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { readRuntimeInputs } from '../../../scripts/runtime-inputs.mjs'

test('the desktop runtime uses an integrity-checked npm closure for the selected DSH version', () => {
  const { engine } = readRuntimeInputs()
  const lock = JSON.parse(readFileSync(`engine/dsh-dependencies/${engine.version}/package-lock.json`, 'utf8'))
  expect(lock.lockfileVersion).toBe(3)
  expect(lock.packages['']).toMatchObject({ name: '@deepseek-ai/dsh', version: engine.version })
  const { '': root, ...packages } = lock.packages
  for (const name of Object.keys(root.dependencies)) {
    expect(packages[`node_modules/${name}`], name).toBeDefined()
  }
  for (const pkg of Object.values(packages) as { resolved: string, integrity: string }[]) {
    expect(new URL(pkg.resolved).origin).toBe('https://registry.npmjs.org')
    expect(pkg.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/)
  }
})

test('staging enforces package exclusions, patch boundaries and source integrity', () => {
  execFileSync(process.execPath, ['--test', resolve('scripts/prepare-dsh-runtime.test.mjs')], {
    stdio: 'inherit',
    timeout: 120_000,
  })
}, 130_000)
