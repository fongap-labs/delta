/** Independent validation on the immutable trusted base; candidate files are limited to version-scoped data. */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertReviewedDependencySurface, extractVerifiedArchive } from './dsh-candidate-prepare.mjs'
import { fetchRuntimeArchive, validateRuntime } from './dsh-candidate-runtime.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const upstream = 'https://github.com/deepseek-ai/deepseek-harness.git'
const sha = /^[0-9a-f]{40}$/
const digest = value => `sha256:${createHash('sha256').update(value).digest('hex')}`
const git = (args, cwd = root) => execFileSync('git', args, {
  cwd, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024,
  env: {...process.env, GIT_TERMINAL_PROMPT:'0', GIT_CONFIG_NOSYSTEM:'1'}
})
const source = version => `https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${version}.tgz`
export async function verifyArtifact(version, expected, fetchImpl = fetch, output) {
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
  const chunks = output ? [] : null
  let bytes = 0
  const reader = artifact.body.getReader()
  while (true) {
    const {done,value} = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > 32*1024*1024) { await reader.cancel(); throw new Error('Artifact exceeds bound') }
    h256.update(value); h512.update(value)
    if (chunks) chunks.push(Buffer.from(value))
  }
  const actual = `sha256:${h256.digest('hex')}`
  if (!bytes || `sha512-${h512.digest('base64')}` !== meta.dist.integrity || actual !== expected) throw new Error('Artifact integrity mismatch')
  if (chunks) writeFileSync(output, Buffer.concat(chunks, bytes), {flag:'wx'})
  return actual
}
export function assertLockIdentity(lock, tag, version, commit) {
  if (lock?.schema_version !== 1 || lock.engine?.repository !== upstream.slice(0,-4) ||
      lock.engine?.ref !== tag || tag !== `dsh-v${version}` || lock.engine?.version !== version ||
      lock.engine?.commit !== commit || !sha.test(commit) || lock.source?.mode !== 'fixed-commit' ||
      !/^sha256:[0-9a-f]{64}$/.test(lock.source.tarball_integrity ?? '')) throw new Error('Lock identity mismatch')
}
function check(id, status, reason = null, platform = null, layer = 'L1') {
  return {id, layer, platform, required:true, status, error_code:status==='PASS'?null:status==='FAIL'?'IDENTITY_OR_INTEGRITY_FAILED':status==='REVIEW_REQUIRED'?'UPSTREAM_REVIEW_REQUIRED':'PRODUCT_EVIDENCE_UNAVAILABLE', reason}
}
function tagIdentity(tag, commit) {
  if (!/^dsh-v[0-9A-Za-z.+-]+$/.test(tag) || !sha.test(commit)) throw new Error('Invalid tag')
  const rows = git(['ls-remote','--tags',upstream,`refs/tags/${tag}`,`refs/tags/${tag}^{}`]).trim().split('\n')
  const direct = rows.find(x=>x.endsWith(`\trefs/tags/${tag}`))
  const peeled = rows.find(x=>x.endsWith(`\trefs/tags/${tag}^{}`))
  if (!direct || (peeled??direct).split('\t')[0]!==commit) throw new Error('Official tag identity mismatch')
}
export function assertReviewableUpstreamDiff(paths, reviewed = null, actualDigest = null) {
  if(reviewed!==null){
    if(reviewed.source_diff_sha256!==actualDigest) throw new Error('REVIEW_REQUIRED: reviewed upstream diff digest changed')
    return paths.length
  }
  // Changes to the trust boundary cannot be approved by general functional regression alone.
  const sensitive=/(?:^|[\/_.-])(?:permission|sandbox|security|credential|telemetry|analytics|anonymous|liveshare|feedback|auth|authorization|network|remote|webhook)(?:[\/_.-]|$)/i
  if(paths.some(path=>sensitive.test(path))) throw new Error('REVIEW_REQUIRED: upstream trust-boundary source changed')
  return paths.length
}
function sourceDiff(baseline,candidate,reviewed) {
  const dir=mkdtempSync(join(tmpdir(),'dsh-source-diff-'))
  try {
    git(['init','--bare'],dir)
    git(['fetch','--no-tags','--filter=blob:none',upstream,baseline,candidate],dir)
    git(['merge-base','--is-ancestor',baseline,candidate],dir)
    const paths=git(['diff','--no-renames','--name-only',baseline,candidate,'--'],dir).trim().split('\n').filter(Boolean)
    const raw=git(['diff','--raw','-z','--no-renames','--no-abbrev',baseline,candidate,'--'],dir)
    return assertReviewableUpstreamDiff(paths,reviewed,digest(raw))
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
export function assertCandidateDataPaths(changes, version, trustedPatches = false) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Invalid candidate version')
  const expected = new Map([
    ['engine/lock.json','M'],['engine/runtime-inputs.json','M'],['engine/upstream-decisions.json','M'],
    [`engine/dsh-dependencies/${version}/package-lock.json`,'A'],
    ...(!trustedPatches?[[`engine/dsh-patches/${version}/manifest.json`,'A']]:[]),
  ])
  const prefix=`engine/dsh-patches/${version}/`
  const seen=new Set()
  for(const raw of changes.trim().split('\n')){
    const [status,path,...extra]=raw.split('\t')
    if(extra.length || seen.has(path) || (expected.has(path) ? expected.get(path)!==status : trustedPatches||status!=='A'||!path.startsWith(prefix)||! /^[0-9A-Za-z][0-9A-Za-z._-]*\.json$/.test(path.slice(prefix.length)))) throw new Error('Unexpected candidate change')
    seen.add(path)
  }
  if([...expected.keys()].some(path=>!seen.has(path))) throw new Error('Incomplete prepared candidate')
  return [...seen]
}
function scopeLock(lock){
  const {version,ref,commit,selected_at,selection,...engine}=lock.engine
  const {tarball_integrity,...source}=lock.source
  return JSON.stringify({...lock,engine,source})
}
function readAt(ref,path){
  if(!/^100644 blob [0-9a-f]{40}\t/.test(git(['ls-tree',ref,'--',path]))) throw new Error('Not a regular data file')
  return git(['show',`${ref}:${path}`])
}
/** A prospective patch set is trusted only from the already merged immutable base.
 * No candidate-supplied review declaration is accepted.
 */
export function assertTrustedPatchReview(manifest,baseline,candidate){
  const reviewed=manifest?.reviewed_source
  if(manifest?.schema_version!==1||manifest.version!==candidate.engine.version||
     manifest.engine!==candidate.engine.ref||manifest.rebased_from!==baseline.engine.version||
     reviewed?.baseline_commit!==baseline.engine.commit||reviewed?.candidate_commit!==candidate.engine.commit||
     reviewed?.artifact_digest!==candidate.source.tarball_integrity||
     !/^sha256:[0-9a-f]{64}$/.test(reviewed?.source_diff_sha256??'')||
     !Array.isArray(manifest.patches)||manifest.patches.length===0||manifest.patches.length>50)
    throw new Error('REVIEW_REQUIRED: trusted patch review identity mismatch')
  return reviewed
}
export function readTrustedPatchSet(base,baseline,candidate){
  const prefix=`engine/dsh-patches/${candidate.engine.version}/`
  const path=prefix+'manifest.json'
  const listed=git(['ls-tree','-r','--name-only',base,'--',prefix]).trim()
  if(!listed) return null
  const raw=readAt(base,path),manifest=JSON.parse(raw)
  const reviewed=assertTrustedPatchReview(manifest,baseline,candidate)
  const files={[path]:raw}
  for(const entry of manifest.patches){
    if(!/^[0-9A-Za-z][0-9A-Za-z._-]*\.json$/.test(entry.file)||entry.target_version!==candidate.engine.version)
      throw new Error('REVIEW_REQUIRED: reviewed patch path or version invalid')
    const p=prefix+entry.file
    if(Object.hasOwn(files,p)) throw new Error('Duplicate trusted patch path')
    const bytes=readAt(base,p)
    if(digest(bytes)!=='sha256:'+entry.sha256) throw new Error('Trusted patch digest mismatch')
    const patch=JSON.parse(bytes)
    if(patch.patch_id!==entry.patch_id||patch.order!==entry.order||patch.target!==entry.target||patch.version!==entry.target_version)
      throw new Error('Trusted patch identity mismatch')
    files[p]=bytes
  }
  if(listed.split('\n').sort().join('\n')!==Object.keys(files).sort().join('\n')) throw new Error('Unlisted trusted patch file')
  return {files,reviewed}
}
function verifyPreparedData(base,head,baseline,candidate,paths,trusted,tarball) {
  const version=candidate.engine.version
  const oldInputs=JSON.parse(readAt(base,'engine/runtime-inputs.json'))
  const inputs=JSON.parse(readAt(head,'engine/runtime-inputs.json'))
  const archive=candidate.source.tarball_integrity
  const { [archive]:added,...previous }=inputs
  if(Object.hasOwn(oldInputs,archive)||JSON.stringify(previous)!==JSON.stringify(oldInputs)||
     !/^sha256:[0-9a-f]{64}$/.test(added?.package_manifest_sha256??'') ||
     !/^sha256:[0-9a-f]{64}$/.test(added?.install_tree_sha256_by_platform?.['linux-x64']??'') ||
     added?.install_tree_sha256!==added?.install_tree_sha256_by_platform?.['windows-x64'] ||
     !/^sha256:[0-9a-f]{64}$/.test(added?.install_tree_sha256??'')) throw new Error('Missing immutable cross-platform inputs')
  const prior=JSON.parse(readAt(base,'engine/upstream-decisions.json'))
  const next=JSON.parse(readAt(head,'engine/upstream-decisions.json'))
  if(prior.upstreamTag!==baseline.engine.ref||next.upstreamTag!==candidate.engine.ref||
     JSON.stringify({...prior,upstreamTag:null})!==JSON.stringify({...next,upstreamTag:null})) throw new Error('Capability decisions changed')
  const dependency=JSON.parse(readAt(head,`engine/dsh-dependencies/${version}/package-lock.json`))
  const oldDependency=JSON.parse(readAt(base,`engine/dsh-dependencies/${baseline.engine.version}/package-lock.json`))
  const prefix=`engine/dsh-patches/${version}/`
  if(trusted){
    for(const [path,bytes] of Object.entries(trusted.files)){
      if(paths.includes(path)||readAt(head,path)!==bytes) throw new Error('Previously reviewed patch changed')
    }
  }else{
    const patchManifest=JSON.parse(readAt(head,prefix+'manifest.json'))
    const priorManifest=JSON.parse(readAt(base,`engine/dsh-patches/${baseline.engine.version}/manifest.json`))
    if(patchManifest.version!==version||patchManifest.engine!==candidate.engine.ref||patchManifest.rebased_from!==baseline.engine.version||
       !Array.isArray(patchManifest.patches)||patchManifest.patches.length!==priorManifest.patches.length) throw new Error('Patch manifest mismatch')
    const patchPaths=new Set([prefix+'manifest.json'])
    for(let i=0;i<patchManifest.patches.length;i++){
      const entry=patchManifest.patches[i],old=priorManifest.patches[i]
      if(!/^[0-9A-Za-z][0-9A-Za-z._-]*\.json$/.test(entry.file)||entry.file!==old.file||entry.order!==old.order||
         entry.target!==old.target||entry.patch_id!==old.patch_id.split(baseline.engine.version).join(version)||entry.target_version!==version) throw new Error('Patch inventory changed')
      const path=prefix+entry.file
      if(patchPaths.has(path)||!paths.includes(path)) throw new Error('Unexpected patch entry')
      patchPaths.add(path)
      if(digest(readAt(head,path))!=='sha256:'+entry.sha256) throw new Error('Patch digest mismatch')
    }
    if(paths.filter(path=>path.startsWith(prefix)).length!==patchPaths.size) throw new Error('Unlisted patch file')
  }
  const work=mkdtempSync(join(tmpdir(),'dsh-verified-manifest-'))
  try{
    const install=join(work,'install')
    mkdirSync(install)
    const raw=extractVerifiedArchive(tarball,install)
    if(digest(raw)!==added.package_manifest_sha256) throw new Error('Official package manifest digest mismatch')
    assertReviewedDependencySurface(oldDependency,dependency,JSON.parse(raw),next.decisions)
  }finally{rmSync(work,{recursive:true,force:true})}
}
/** Bind shared evidence to the trusted Git blob, not checkout-specific line endings.
 * Reject every worktree difference except Git's exact LF-to-CRLF conversion. */
export function readDshDigestInput(verifier,path,checkoutRoot=root) {
  if(!sha.test(verifier)) throw new Error('Invalid verifier SHA')
  const canonical=git(['show',`${verifier}:${path}`],checkoutRoot)
  const actual=readFileSync(join(checkoutRoot,path),'utf8')
  if(actual!==canonical&&actual!==canonical.replace(/(?<!\r)\n/g,'\r\n')) throw new Error('Trusted digest input differs from verifier: '+path)
  return canonical
}
export function digestInputs(baseLock,candidateLock,verifier,checkoutRoot=root) {
  const read = path => readDshDigestInput(verifier,path,checkoutRoot)
  return {
    policy_digest:digest(JSON.stringify({baselineLock:baseLock,candidateLock,reviewedSurface:read('.github/execution-manifest.json'),capabilityDecisions:read('engine/upstream-decisions.json'),
      dshPatchRules:read('engine/dsh-patches/rules.json')})),
    test_digest:digest(JSON.stringify({verifier:read('engine/validation/dsh-candidate-report.mjs'),upstreamSurfaceAudit:read('engine/validation/dsh-candidate-report.spec.mjs'),capabilityDecisionAudit:read('.github/workflows/dsh-upstream-validation.yml'),dshRuleEvaluator:read('scripts/dsh-patch-rules.mjs'),
      dshPatchPlanner:read('scripts/check-dsh-patch-upgrade.mjs'),dshPatchApplier:read('scripts/apply-dsh-patches.mjs'),
      candidatePreparation:read('engine/validation/dsh-candidate-prepare.mjs'),dshRuleTests:read('scripts/dsh-patch-rules.test.mjs')})),
    environment_digest:digest(JSON.stringify({platform:process.platform,arch:process.arch,node:process.version}))
  }
}
async function runValidation(archives) {
  const {DSH_CANDIDATE_TAG:tag, DSH_CANDIDATE_VERSION:version, DSH_CANDIDATE_SHA:commit, DSH_TIER:tier,
    DSH_TARGET_BASE_SHA:base, DSH_TARGET_HEAD_SHA:head, DSH_TARGET_BRANCH:branch, DSH_TARGET_PR_NUMBER:prRaw,
    DSH_REPORT_PATH:path, GITHUB_RUN_ID:run, GITHUB_RUN_ATTEMPT:attempt, GITHUB_WORKFLOW_SHA:verifier}=process.env
  if (![base,head,commit,verifier].every(x=>sha.test(x??'')) || !['L1','L2','L3'].includes(tier) ||
      branch!==process.env.GITHUB_REF_NAME || !/^[1-9][0-9]*$/.test(prRaw??'') || !path || !run || !attempt ||
      process.env.GITHUB_REPOSITORY!=='fongap-labs/delta') throw new Error('Invalid immutable validation context')
  const baseRaw=git(['show',`${base}:engine/lock.json`])
  const candidateRaw=git(['show',`${head}:engine/lock.json`])
  const baseline=JSON.parse(baseRaw), candidate=JSON.parse(candidateRaw)
  const checks=[]; let artifactDigest=null; let paths=[],trusted=null
  const execute=async (id, fn)=>{
    try { await fn(); checks.push(check(id,'PASS')) }
    catch(error) { const review=String(error?.message??'').startsWith('REVIEW_REQUIRED:'); checks.push(check(id,review?'REVIEW_REQUIRED':'FAIL',review?'Upstream trust boundary or dependency changes need review.':'Immutable identity or integrity verification failed.')) }
  }
  await execute('candidate.identity',async ()=>{
    assertLockIdentity(candidate,tag,version,commit)
    if (verifier!==base || git(['rev-parse','HEAD']).trim()!==base || scopeLock(baseline)!==scopeLock(candidate)) throw new Error('Untrusted snapshot')
    trusted=readTrustedPatchSet(base,baseline,candidate)
    paths=assertCandidateDataPaths(git(['diff','--no-renames','--name-status',base,head,'--']),version,Boolean(trusted))
    for(const file of paths) readAt(head,file)
    tagIdentity(tag,commit)
    artifactDigest=await fetchRuntimeArchive(version,candidate.source.tarball_integrity,archives.candidate)
  })
  await execute('baseline.lock',async ()=>{
    assertLockIdentity(baseline,baseline.engine.ref,baseline.engine.version,baseline.engine.commit)
    tagIdentity(baseline.engine.ref,baseline.engine.commit)
    if(tier==='L3') await fetchRuntimeArchive(baseline.engine.version,baseline.source.tarball_integrity,archives.baseline)
    else await verifyArtifact(baseline.engine.version,baseline.source.tarball_integrity)
  })
  await execute('upstream.source_diff',()=>sourceDiff(baseline.engine.commit,commit,trusted?.reviewed??null))
  if(artifactDigest) await execute('upstream.surface',()=>verifyPreparedData(base,head,baseline,candidate,paths,trusted,archives.candidate))
  else checks.push(check('upstream.surface',checks[0].status,'Candidate identity validation did not pass.'))
  const surfaceStatus=checks.find(item=>item.id==='upstream.surface')?.status??'FAIL'
  checks.push(check('upstream.decisions',surfaceStatus,surfaceStatus==='PASS'?null:'Prepared input or reviewed capability decision closure not accepted.'))
  if(tier!=='L1' && checks.every(item=>item.status==='PASS')) checks.push(...await validateRuntime({root,base,head,tier,archives}))
  const status=checks.some(x=>x.status==='FAIL')?'FAIL':checks.some(x=>x.status==='REVIEW_REQUIRED')?'REVIEW_REQUIRED':checks.some(x=>x.status!=='PASS')?'BLOCKED':'PASS'
  const report={schema_version:'1.0',overall_status:status,tier,
    target:{repository:'fongap-labs/delta',branch,pr_number:Number(prRaw),head_sha:head,base_sha:base,tested_sha:head},
    upstream:{repository:'deepseek-ai/deepseek-harness',version,tag,commit_sha:commit},
    baseline:{version:baseline.engine.version,commit_sha:baseline.engine.commit,lock_digest:digest(baseRaw),cache_key:null,cached:false},
    candidate:{version,tag,commit_sha:commit,digest:artifactDigest,lock_digest:digest(candidateRaw)},
    execution:{mode:'ci',run_id:run,run_attempt:Number(attempt),workflow_ref:process.env.GITHUB_WORKFLOW_REF,verifier_sha:verifier,...digestInputs(baseRaw,candidateRaw,verifier)},
    checks,blocking_reasons:[...new Set(checks.filter(x=>x.status!=='PASS').map(x=>x.error_code))],resource_usage:{os_matrix:[process.platform==='win32'?'windows-x64':'linux-x64'],duration_seconds:null,runner_minutes:null},artifacts:[],generated_at:new Date().toISOString()}
  mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify(report,null,2)+'\n')
  console.log(`DSH candidate ${tier}: ${status}; higher tiers require actual runtime acceptance.`)
  if(status!=='PASS') process.exitCode=1
}
if(import.meta.main) {
  const work=mkdtempSync(join(tmpdir(),'dsh-verified-archives-'))
  try {
    await runValidation({candidate:join(work,'candidate.tgz'),baseline:join(work,'baseline.tgz')})
  } finally {
    rmSync(work,{recursive:true,force:true,maxRetries:5,retryDelay:250})
  }
}
