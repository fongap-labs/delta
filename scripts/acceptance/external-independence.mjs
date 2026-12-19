/**
 * Verify that core deterministic capabilities and the headless product entry
 * still run when no model credentials are configured and outbound HTTP(S)
 * proxies point at an unreachable loopback port. This is runtime evidence for
 * external-service independence alongside the static autonomy gates.
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const VITEST = 'node_modules/vitest/vitest.mjs'
const DEAD_PROXY = 'http://127.0.0.1:9'
const CREDENTIAL_KEYS = [
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
]

const env = { ...process.env }
for (const key of CREDENTIAL_KEYS) delete env[key]
for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
  env[key] = DEAD_PROXY
}
env.NO_PROXY = '127.0.0.1,localhost'
env.no_proxy = env.NO_PROXY

const checks = [
  {
    name: 'headless-product-entry-without-external-services',
    args: [
      VITEST, 'run', '--config', 'vitest.e2e.config.ts',
      'apps/cli/tests/profiles/headless/tests/keyless-smoke.e2e.ts', '--reporter=dot',
    ],
  },
  {
    name: 'deterministic-workflows-and-local-tools-without-model',
    args: [
      VITEST, 'run',
      'packages/workflow/workflow/tests/workflow.spec.ts',
      'packages/fs/tool-fs/tests/tools.spec.ts',
      'packages/document/tool-office/tests/tool-office.spec.ts',
      'packages/core/tools/tests/tools.spec.ts',
      '--reporter=dot',
    ],
  },
]

const results = []
for (const check of checks) {
  const run = spawnSync(process.execPath, check.args, {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const exitStatus = run.status ?? 1
  const summary = output.split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => /Tests?\s+\d+|Test Files?\s+\d+/u.test(line))
    .slice(-2)
  results.push({ name: check.name, exitStatus, summary })
  if (exitStatus !== 0) {
    process.stderr.write(`external-independence: ${check.name} failed (exit ${exitStatus})\n${output.slice(-12000)}\n`)
    process.exitCode = exitStatus
    break
  }
}

if (results.every(result => result.exitStatus === 0)) {
  process.stdout.write(`${JSON.stringify({
    status: 'passed',
    blockedProxy: DEAD_PROXY,
    removedCredentialKeys: CREDENTIAL_KEYS.filter(key => !/proxy/i.test(key)),
    checks: results,
  })}\n`)
}
