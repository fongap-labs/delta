/** Independent, non-executing candidate evidence for the clean product root.
 * Product-level runtime acceptance remains blocked until a real product exists.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const upstream = 'https://github.com/deepseek-ai/deepseek-harness.git'
const sha = /^[0-9a-f]{40}$/
const digest = value => `sha256:${createHash('sha256').update(value).digest('hex')}`
const git = (args, cwd = root) => execFileSync('git', args, {
  cwd, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024,
  env: {...process.env, GIT_TERMINAL_PROMPT:'0', GIT_CONFIG_NOSYSTEM:'1'}
})
const source = version => `https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${version}.tgz`
export async function verifyArtifact(version, expected, fetchImpl = fetch) {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version) ||
      !/^sha256:[0-9a-f]{64}$/.test(expected)) throw new Error('Invalid artifact identity')
  const get = url => fetchImpl(url, {redirect:'error', signal:AbortSignal.timeout(60000)})
  const res = await get(`https://registry.npmjs.org/@deepseek-ai%2Fdsh/${version}`)
  if (!res.ok) throw new Error('Official npm metadata unavailable')
  const meta = await res.json()
  if (meta.name !== '@deepseek-ai/dsh' || meta.version !== version || meta.dist?.tarball !== source(version) ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(meta.dist?.integrity ?? '')) throw new Error('Official npm identity mismatch')
  const artifact = await get(source(version))
  if (!artifact.ok || !artifact.body) throw new Error('Official artifact unavailable')
  const h256 = createHash('sha256'), h512 = createHash('sha512')
  let bytes = 0
  const reader = artifact.body.getReader()
  while (true) {
    const {done,value} = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > 32*1024*1024) { await reader.cancel(); throw new Error('Artifact exceeds bound') }
    h256.update(value); h512.update(value)
  }
  const actual = `sha256:${h256.digest('hex')}`
  if (!bytes || `sha512-${h512.digest('base64')}` !== meta.dist.integrity || actual !== expected) throw new Error('Artifact integrity mismatch')
  return actual
}
export function assertLockIdentity(lock, tag, version, commit) {
  if (lock?.schema_version !== 1 || lock.engine?.repository !== upstream.slice(0,-4) ||
      lock.engine?.ref !== tag || tag !== `dsh-v${version}` || lock.engine?.version !== version ||
      lock.engine?.commit !== commit || !sha.test(commit) || lock.source?.mode !== 'fixed-commit' ||
      !/^sha256:[0-9a-f]{64}$/.test(lock.source.tarball_integrity ?? '')) throw new Error('Lock identity mismatch')
}
function check(id, status, reason = null, platform = null, layer = 'L1') {
  return {id, layer, platform, required:true, status, error_code:status==='PASS'?null:status==='FAIL'?'IDENTITY_OR_INTEGRITY_FAILED':'PRODUCT_EVIDENCE_UNAVAILABLE', reason}
}
function tagIdentity(tag, commit) {
  if (!/^dsh-v[0-9A-Za-z.+-]+$/.test(tag) || !sha.test(commit)) throw new Error('Invalid tag')
  const rows = git(['ls-remote','--tags',upstream,`refs/tags/${tag}`,`refs/tags/${tag}^{}`]).trim().split('\n')
  const direct = rows.find(x=>x.endsWith(`\trefs/tags/${tag}`))
  const peeled = rows.find(x=>x.endsWith(`\trefs/tags/${tag}^{}`))
  if (!direct || (peeled??direct).split('\t')[0]!==commit) throw new Error('Official tag identity mismatch')
}
function sourceDiff(baseline,candidate) {
  const dir=mkdtempSync(join(tmpdir(),'dsh-source-diff-'))
  try {
    git(['init','--bare'],dir)
    git(['fetch','--no-tags','--filter=blob:none',upstream,baseline,candidate],dir)
    git(['merge-base','--is-ancestor',baseline,candidate],dir)
    return git(['diff','--no-renames','--name-only',baseline,candidate,'--'],dir).trim().split('\n').filter(Boolean).length
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
function digestInputs(baseLock,candidateLock) {
  const read = path => readFileSync(join(root,path),'utf8')
  return {
    policy_digest:digest(JSON.stringify({baselineLock:baseLock,candidateLock,reviewedSurface:read('.github/execution-manifest.json'),capabilityDecisions:read('engine/upstream-decisions.json')})),
    test_digest:digest(JSON.stringify({verifier:read('engine/validation/dsh-candidate-report.mjs'),upstreamSurfaceAudit:read('engine/validation/dsh-candidate-report.spec.mjs'),capabilityDecisionAudit:read('.github/workflows/dsh-upstream-validation.yml')})),
    environment_digest:digest(JSON.stringify({platform:process.platform,arch:process.arch,node:process.version}))
  }
}
async function main() {
  const {DSH_CANDIDATE_TAG:tag, DSH_CANDIDATE_VERSION:version, DSH_CANDIDATE_SHA:commit, DSH_TIER:tier,
    DSH_TARGET_BASE_SHA:base, DSH_TARGET_HEAD_SHA:head, DSH_TARGET_BRANCH:branch, DSH_TARGET_PR_NUMBER:prRaw,
    DSH_REPORT_PATH:path, GITHUB_RUN_ID:run, GITHUB_RUN_ATTEMPT:attempt, GITHUB_WORKFLOW_SHA:verifier}=process.env
  if (![base,head,commit,verifier].every(x=>sha.test(x??'')) || !['L1','L2','L3'].includes(tier) ||
      branch!=='main' || !/^[1-9][0-9]*$/.test(prRaw??'') || !path || !run || !attempt ||
      process.env.GITHUB_REPOSITORY!=='fongap-labs/delta') throw new Error('Invalid immutable validation context')
  const baseRaw=git(['show',`${base}:engine/lock.json`])
  const candidateRaw=git(['show',`${head}:engine/lock.json`])
  const baseline=JSON.parse(baseRaw), candidate=JSON.parse(candidateRaw)
  const checks=[]; let artifactDigest=null
  const execute=async (id, fn)=>{
    try { await fn(); checks.push(check(id,'PASS')) }
    catch { checks.push(check(id,'FAIL','Immutable identity or integrity verification failed.')) }
  }
  await execute('candidate.identity',async ()=>{
    assertLockIdentity(candidate,tag,version,commit)
    if (verifier!==base || git(['diff','--no-renames','--name-only',base,head,'--']).trim()!=='engine/lock.json') throw new Error('Untrusted snapshot')
    tagIdentity(tag,commit)
    artifactDigest=await verifyArtifact(version,candidate.source.tarball_integrity)
  })
  await execute('baseline.lock',async ()=>{
    assertLockIdentity(baseline,baseline.engine.ref,baseline.engine.version,baseline.engine.commit)
    tagIdentity(baseline.engine.ref,baseline.engine.commit)
    await verifyArtifact(baseline.engine.version,baseline.source.tarball_integrity)
  })
  await execute('upstream.source_diff',()=>sourceDiff(baseline.engine.commit,commit))
  checks.push(check('upstream.surface','BLOCKED','No approved complete product surface exists for the clean product tree.'))
  checks.push(check('upstream.decisions','BLOCKED','Candidate-specific dependency and permission closure has not been validated.'))
  if(tier!=='L1') checks.push(check('runtime.candidate_build','BLOCKED','The clean product build and real isolated runtime acceptance are not implemented.','linux-x64','L2'))
  if(tier==='L3') checks.push(check('product.regression.linux','BLOCKED','The clean product and regression scenarios are not implemented.','linux-x64','L3'))
  const status=checks.some(x=>x.status==='FAIL')?'FAIL':'BLOCKED'
  const report={schema_version:'1.0',overall_status:status,tier,
    target:{repository:'fongap-labs/delta',branch,pr_number:Number(prRaw),head_sha:head,base_sha:base,tested_sha:head},
    upstream:{repository:'deepseek-ai/deepseek-harness',version,tag,commit_sha:commit},
    baseline:{version:baseline.engine.version,commit_sha:baseline.engine.commit,lock_digest:digest(baseRaw),cache_key:null,cached:false},
    candidate:{version,tag,commit_sha:commit,digest:artifactDigest,lock_digest:digest(candidateRaw)},
    execution:{mode:'ci',run_id:run,run_attempt:Number(attempt),workflow_ref:process.env.GITHUB_WORKFLOW_REF,verifier_sha:verifier,...digestInputs(baseRaw,candidateRaw)},
    checks,blocking_reasons:['PRODUCT_EVIDENCE_UNAVAILABLE'],resource_usage:{os_matrix:['linux-x64'],duration_seconds:null,runner_minutes:null},artifacts:[],generated_at:new Date().toISOString()}
  mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify(report,null,2)+'\n')
  console.log(`DSH candidate ${tier}: ${status}; product acceptance not run.`)
  process.exitCode=1
}
if(import.meta.main) await main()
