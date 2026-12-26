import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const root = fileURLToPath(new URL('../', import.meta.url))
const lock = JSON.parse(await readFile(join(root, 'engine/lock.json'), 'utf8'))
assert.equal(process.platform, 'linux', 'The isolated probe requires Linux and Bubblewrap.')
const bytes = await readFile(join(root, lock.probe.lockfile))
assert.equal(createHash('sha256').update(bytes).digest('hex'), lock.probe.lock_sha256)
const metadata = JSON.parse(bytes).packages
assert.equal(metadata[''].dependencies[lock.source.package], lock.engine.version)
assert.equal(metadata['node_modules/' + lock.source.package].integrity, lock.source.registry_integrity)
const dir = await mkdtemp(join(tmpdir(), 'delta-r0-clean-room-'))
const install = join(dir, 'runtime')
const cache = join(dir, 'cache')
const sandbox = [
  '--unshare-all', '--die-with-parent', '--new-session',
  '--ro-bind', '/usr', '/usr',
  '--symlink', 'usr/bin', '/bin',
  '--symlink', 'usr/lib', '/lib',
  '--symlink', 'usr/lib64', '/lib64',
  '--ro-bind', process.execPath, '/node',
  '--dir', '/etc', '--proc', '/proc', '--dev', '/dev',
  '--tmpfs', '/tmp', '--clearenv',
  '--setenv', 'HOME', '/tmp',
  '--setenv', 'DSH_HOME', '/tmp/dsh-probe',
  '--setenv', 'DSH_TELEMETRY_DISABLED', '1',
  '--setenv', 'PATH', '/usr/bin:/bin',
]
try {
  // Probe namespace isolation before installing. Fail rather than running an unsandboxed agent.
  execFileSync('bwrap', [...sandbox, '/usr/bin/true'], { timeout: 10000, stdio: 'inherit' })
  await mkdir(install)
  await mkdir(cache)
  await writeFile(join(install, 'package.json'), JSON.stringify({
    name: metadata[''].name, private: true,
    dependencies: { [lock.source.package]: lock.engine.version },
  }))
  await writeFile(join(install, 'package-lock.json'), bytes)
  execFileSync('npm', ['ci', '--ignore-scripts', '--registry', 'https://registry.npmjs.org', '--cache', cache, '--no-audit', '--no-fund'], {
    cwd: install, env: { HOME: dir, PATH: process.env.PATH, npm_config_userconfig: '/dev/null' },
    timeout: 300000, stdio: 'inherit',
  })
  execFileSync('bwrap', [...sandbox, '--ro-bind', install, '/runtime', '--chdir', '/runtime',
    '/node', '/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js', '--help'], { timeout: 15000, stdio: 'inherit' })
  console.log('PASS: isolated official CLI help. This is not a task, privacy, trimming or release acceptance.')
} finally {
  await rm(dir, { recursive: true, force: true })
}
