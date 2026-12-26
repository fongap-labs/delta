import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const policy = JSON.parse(readFileSync(new URL('../engine/rebuild-policy.json', import.meta.url), 'utf8'))
const lock = JSON.parse(readFileSync(new URL('../engine/lock.json', import.meta.url), 'utf8'))
const legacy = new Set(policy.unconditionally_forbidden_blob_sha1)
const deltaCandidates = new Set(policy.delta_candidate_blob_sha1)
for (const path of ['vendor', 'native', 'packages/experimental']) assert.equal(existsSync(path), false, `Forbidden legacy directory: ${path}`)
for (const path of execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)) {
  if (!existsSync(path) || !/^(apps|packages|plugins|engine|scripts)\//.test(path)) continue
  const bytes = readFileSync(path)
  const digest = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
  assert.ok(!legacy.has(digest), `Legacy product source/blob copied into ${path}`)
  if (deltaCandidates.has(digest)) {
    const record = policy.approved_delta_reuse.find(item => item.path === path && item.sha1 === digest)
    assert.ok(record && record.origin_review && record.independent_test && record.test_evidence, `Delta candidate requires explicit reviewed reuse evidence: ${path}`)
  }
  if (/^(apps|packages|plugins)\//.test(path) && /\.(mjs|cjs|js|ts|tsx|jsx|json)$/.test(path)) {
    assert.doesNotMatch(bytes.toString('utf8'), /@deepseek-ai\/dsh(?:-[a-z0-9-]+)?(?:\/|["'])/, `Engine-specific dependency in product layer: ${path}`)
  }
}
assert.equal(lock.policy.baseline_sha, policy.baseline_sha)
assert.equal(lock.policy.production_install, 'BLOCKED_PENDING_TRIMMING_AND_RUNTIME_ACCEPTANCE')
console.log('PASS: clean candidate tree; this is not product acceptance.')
if (process.argv.includes('--ci')) {
  // The existing central manifest calls this entry point. This is evidence-only
  // while the reconstruction is incomplete: even a successful probe cannot
  // turn the product CI gate green. Never replace namespace isolation with a
  // direct Node invocation.
  const probe = spawnSync(process.execPath, ['engine/probe-runtime.mjs'], {
    timeout: 390000,
    stdio: 'inherit',
  })
  if (probe.error || probe.status !== 0) {
    console.error('BLOCKED: official runtime isolation/start probe did not pass.')
  } else {
    console.log('PASS: official runtime help probe; full product remains blocked.')
  }
}
if (process.argv.includes('--ci') || !process.argv.includes('--static-rebuild')) {
  console.error('BLOCKED: production trimming, runtime permission enforcement, product and release acceptance remain incomplete.')
  process.exitCode = 1
}
