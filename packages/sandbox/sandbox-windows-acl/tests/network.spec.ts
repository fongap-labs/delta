/**
 * End-to-end network isolation through the REAL runner entry: `--network deny`
 * launches the child in a zero-capability AppContainer, so the same TCP probe
 * that connects unconfined is refused, while the workspace stays readable
 * (read-only) and writable (workspace-write) through package-SID ACEs.
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const isWin32 = process.platform === 'win32'
const runnerEntry = fileURLToPath(new URL('../src/runner.ts', import.meta.url))

function runRunner(args: string[], timeoutMs = 120_000) {
  return spawnSync(process.execPath, ['--import', 'tsx/esm', runnerEntry, ...args], {
    timeout: timeoutMs,
    encoding: 'utf8',
  })
}

// 10 when the TCP connection succeeds, 20 when it is refused or blocked.
const connectProbe = [
  "const net = require('node:net')",
  "const socket = net.connect(53, '8.8.8.8')",
  "socket.on('connect', () => process.exit(10))",
  "socket.on('error', () => process.exit(20))",
  'setTimeout(() => process.exit(40), 5000)',
].join('\n')

describe.skipIf(!isWin32)('windows-acl runner network isolation', () => {
  let root!: string
  let workspace!: string
  let tempRoot!: string

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'dsh-acl-network-'))
    workspace = join(root, 'workspace')
    tempRoot = join(root, 'temp')
    mkdirSync(workspace)
    mkdirSync(tempRoot)
    writeFileSync(join(workspace, 'secret.txt'), 'secret')
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('denies TCP while workspace reads and writes still succeed under workspace-write', () => {
    const probe = [
      "const fs = require('node:fs')",
      'const workspace = process.argv[1]',
      'try {',
      "  fs.writeFileSync(workspace + '/child.txt', 'child')",
      "  if (fs.readFileSync(workspace + '/child.txt', 'utf8') !== 'child') process.exit(31)",
      "  if (fs.readFileSync(workspace + '/secret.txt', 'utf8') !== 'secret') process.exit(32)",
      '} catch (error) {',
      "  console.error('FILE: ' + error)",
      '  process.exit(30)',
      '}',
      connectProbe,
    ].join('\n')
    const control = spawnSync(process.execPath, ['-e', probe, workspace], { timeout: 30_000, encoding: 'utf8' })
    expect(control.status, `the unconfined control probe must connect: ${control.stderr}`).toBe(10)

    const result = runRunner([
      '--workspace', workspace, '--temp', tempRoot, '--mode', 'workspace-write', '--network', 'deny',
      '--', process.execPath, '-e', probe, workspace,
    ])
    expect(result.status, `stderr: ${result.stderr}`).toBe(20)
    expect(readFileSync(join(workspace, 'child.txt'), 'utf8')).toBe('child')
  }, 180_000)

  it('denies TCP under read-only while the workspace stays readable and unwritable', () => {
    const probe = [
      "const fs = require('node:fs')",
      'const workspace = process.argv[1]',
      "try { fs.readFileSync(workspace + '/secret.txt', 'utf8'); console.log('READ: OK') } catch (error) { console.error('READ: ' + error); process.exit(32) }",
      "try { fs.writeFileSync(workspace + '/readonly.txt', 'x'); process.exit(33) } catch { console.log('WRITE: DENIED') }",
      connectProbe,
    ].join('\n')

    const result = runRunner([
      '--workspace', workspace, '--temp', tempRoot, '--mode', 'read-only', '--network', 'deny',
      '--', process.execPath, '-e', probe, workspace,
    ])
    expect(result.status, `stderr: ${result.stderr}`).toBe(20)
    expect(result.stdout).toContain('READ: OK')
    expect(result.stdout).toContain('WRITE: DENIED')
  }, 180_000)

  it('rejects seam-managed write SIDs and an unknown network mode', () => {
    const paired = runRunner([
      '--workspace', workspace, '--temp', tempRoot, '--mode', 'workspace-write', '--network', 'deny',
      '--write-sid', 'S-1-4-1-1', '--temp-write-sid', 'S-1-4-1-1-1', '--', 'cmd', '/c', 'exit', '0',
    ])
    expect(paired.status).toBe(127)
    expect(paired.stderr).toContain('windows-acl-run: --network deny does not accept --write-sid or --temp-write-sid')

    const unknown = runRunner([
      '--workspace', workspace, '--temp', tempRoot, '--mode', 'read-only', '--network', 'sometimes',
      '--', 'cmd', '/c', 'exit', '0',
    ])
    expect(unknown.status).toBe(127)
    expect(unknown.stderr).toContain('windows-acl-run: unknown network mode: sometimes')
  }, 60_000)
})
