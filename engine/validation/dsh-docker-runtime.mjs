// Run the existing product behavior suite in a real, credential-free Linux container.
// This is compatibility evidence, not a distributable Docker release.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const image = 'node:24.24.0-bookworm@sha256:6d0f2491e51b4048eed896495be5b492622e469ccfd8f232ca01304ad639c40c'
const cases = [
  'packages/delta-adapter-dsh/test/dsh-integration.test.mjs',
  'packages/delta-adapter-dsh/test/web-product-kernel.test.mjs',
  'packages/delta-adapter-dsh/test/web-product-kernel-restart.test.mjs',
]

export function dockerProductArgs({ root, runtime, cidFile }) {
  const bind = (source, target) => {
    if (source.includes(',') || !source.startsWith('/')) throw new Error('Invalid Docker input path')
    return ['--mount', `type=bind,source=${source},target=${target},readonly`]
  }
  return [
    'run', '--rm', '--cidfile', cidFile, '--platform', 'linux/amd64', '--pull', 'missing',
    '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '1000:1000', '--init', '--pids-limit', '256',
    '--tmpfs', '/tmp:rw,nosuid,nodev,mode=1777,size=512m',
    '--tmpfs', '/opt/delta/.work:rw,nosuid,nodev,mode=1777,size=512m',
    '--workdir', '/opt/delta', '--env', 'HOME=/tmp',
    '--env', 'DELTA_DSH_CANDIDATE_ROOT=/opt/dsh/package',
    // The locked optional native package is already verified and mounted read-only.
    // Use its original binary, not a materialized executable in a disposable tmpfs.
    '--env', 'NARB_DISABLE_NATIVE_CACHE=1',
    ...bind(join(root, 'packages'), '/opt/delta/packages'),
    ...bind(join(root, 'resources'), '/opt/delta/resources'),
    ...bind(dirname(runtime), '/opt/dsh'),
    image, 'node', '--test', '--test-reporter=tap', '--test-concurrency=1', ...cases,
  ]
}

// Only TAP failure metadata from deterministic, credential-free test fixtures.
// Never emit raw subprocess output, request URLs, stack traces or secrets.
export function dockerFailureDetails(output) {
  const details = []
  let failed = false
  let continuation = false
  const safe = value => value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
    .replace(/\b(?:authorization|bearer|api[-_ ]?key|token|secret|password|credential)\b.*$/i, '[redacted]')
    .replace(/[^\x20-\x7e]/g, '?')
    .slice(0, 240)
  for (const line of output.split(/\r?\n/)) {
    if (/^not ok \d+ - /.test(line)) {
      if (details.length >= 12) break
      failed = true
      continuation = false
      details.push(safe(line))
    } else if (failed && /^\s+\.\.\.$/.test(line)) {
      failed = false
      continuation = false
    } else if (failed && /^\s+(?:error|code|name|failureType):/.test(line)) {
      details.push(safe(line.trim()))
      continuation = /:\s*[|>]\-?\s*$/.test(line)
    } else if (failed && continuation && /^\s+\S/.test(line)) {
      details.push(safe(line.trim()))
      continuation = false
    }
    if (details.length >= 12) break
  }
  return details.join('; ')
}

export function runDockerProduct(root, runtime) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Docker product acceptance requires Linux x64')
  root = realpathSync(root)
  runtime = realpathSync(runtime)
  if (basename(runtime) !== 'package' || !existsSync(join(runtime, 'lib/bin.js')) ||
      !existsSync(join(dirname(runtime), 'node_modules'))) throw new Error('Missing prepared locked Docker runtime')
  const scratch = mkdtempSync(join(tmpdir(), 'delta-docker-acceptance-'))
  const cidFile = join(scratch, 'container.cid')
  // Use only the local runner daemon and a fresh anonymous client config.
  // No agent, model or repository credentials are forwarded to Docker.
  const prefix = ['--config', scratch, '--host', 'unix:///var/run/docker.sock']
  const env = { PATH: process.env.PATH, HOME: scratch, LANG: 'C.UTF-8' }
  const invoke = (args, timeout) => spawnSync('docker', [...prefix, ...args], {
    cwd: scratch, env, encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
  })
  try {
    const result = invoke(dockerProductArgs({ root, runtime, cidFile }), 12 * 60_000)
    if (result.error || result.status !== 0) {
      const failed = dockerFailureDetails(result.stdout ?? '')
      throw new Error(`Real Docker product acceptance failed (exit ${result.status ?? result.error?.code ?? 'unknown'})${failed ? ': ' + failed : ''}.`)
    }
    return result.stdout
  } finally {
    try {
      if (existsSync(cidFile)) {
        const id = readFileSync(cidFile, 'utf8').trim()
        if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid Docker cleanup identity')
        const inspect = invoke(['container', 'inspect', '--format', '{{.Id}}', id], 15_000)
        if (inspect.status === 0) {
          if (inspect.stdout.trim() !== id || invoke(['container', 'rm', '-f', id], 30_000).status !== 0) {
            throw new Error('Docker acceptance container cleanup failed')
          }
        } else if (!/No such (object|container)/i.test(inspect.stderr ?? '')) {
          throw new Error('Docker acceptance cleanup could not confirm container removal')
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}
