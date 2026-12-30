import test from 'node:test'
import assert from 'node:assert/strict'
import {assertRealTests,assertPerformance,runtimePreparationTimeout,cleanupRuntimeWorkspace,childProcessFailureMessage} from './dsh-candidate-runtime.mjs'
import {assertCandidateDataPaths,assertReviewableUpstreamDiff} from './dsh-candidate-report.mjs'
import {aggregateReports} from './dsh-candidate-aggregate.mjs'
test('real test result cannot be satisfied by skips, zero tests, or a failed suite',()=>{
  const complete='# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  assert.equal(assertRealTests(complete,3),3)
  assert.throws(()=>assertRealTests(complete.replace('# skipped 0','# skipped 1'),3),/incomplete/)
  assert.throws(()=>assertRealTests(complete.replace('# pass 3','# pass 2'),3),/incomplete/)
  assert.throws(()=>assertRealTests('',1),/incomplete/)
  assert.throws(()=>assertRealTests(complete,4),/incomplete/)
})
test('child process failures keep a bounded stderr tail for diagnosis',()=>{
  const message=childProcessFailureMessage(['scripts/prepare-dsh-runtime.mjs'],{
    status:1,error:{code:'child'},stderr:'x'.repeat(1500)+'npm ERR! code ETIMEDOUT',
  })
  assert.match(message,/npm ERR! code ETIMEDOUT/)
  assert(message.length<1300)
})
test('performance comparison uses paired cold-run medians and rejects real regression',()=>{
  assert.deepEqual(assertPerformance([1000,1100,1200],[1100,1200,1300]),{baseline_ms:1100,candidate_ms:1200})
  assert.throws(()=>assertPerformance([1000,1100,1200],[3000,3100,3200]),/regression/)
  assert.throws(()=>assertPerformance([1000],[1100]),/Three/)
})
test('candidate verifier refuses product, test or old data modifications',()=>{
  const valid=['M\tengine/lock.json','M\tengine/runtime-inputs.json','M\tengine/upstream-decisions.json',
    'A\tengine/dsh-dependencies/1.1.0/package-lock.json','A\tengine/dsh-patches/1.1.0/manifest.json','A\tengine/dsh-patches/1.1.0/01.json'].join('\n')
  assert.equal(assertCandidateDataPaths(valid,'1.1.0').length,6)
  for(const extra of ['M\tscripts/delta-verify.mjs','M\tengine/dsh-patches/1.0.0/01.json','A\tengine/dsh-patches/1.1.0/evil.mjs'])
    assert.throws(()=>assertCandidateDataPaths(valid+'\n'+extra,'1.1.0'),/Unexpected/)
  assert.throws(()=>assertCandidateDataPaths('M\tengine/lock.json','1.1.0'),/Incomplete/)
})
test('two native reports must share snapshot and only genuine platform evidence passes',()=>{
  const sample={schema_version:'1.0',tier:'L2',overall_status:'PASS',target:{head_sha:'a'},upstream:{commit_sha:'b'},baseline:{version:'1'},candidate:{version:'2'},
    execution:{run_id:'1',run_attempt:1,workflow_ref:'workflow',verifier_sha:'c',policy_digest:'d',test_digest:'e'},blocking_reasons:[]}
  const shared={id:'candidate.identity',layer:'L1',platform:null,status:'PASS',error_code:null}
  const linux={...sample,resource_usage:{os_matrix:['linux-x64']},checks:[shared,{id:'runtime.start.linux',layer:'L2',platform:'linux-x64',status:'PASS'}]}
  const windows={...sample,resource_usage:{os_matrix:['windows-x64']},checks:[shared,{id:'runtime.start.windows',layer:'L2',platform:'windows-x64',status:'PASS'}]}
  assert.equal(aggregateReports(linux,windows).checks.length,3)
  assert.throws(()=>aggregateReports(linux,{...windows,target:{head_sha:'wrong'}}),/snapshot mismatch/)
  assert.throws(()=>aggregateReports(linux,{...windows,checks:linux.checks}),/Incorrect platform/)
  const result=aggregateReports(linux,{...windows,overall_status:'FAIL',checks:[shared,{...windows.checks[1],status:'FAIL',error_code:'FAILED'}]})
  assert.equal(result.overall_status,'FAIL')
})

test('unreviewed changes to the actual upstream trust boundary require review',()=>{
  assert.equal(assertReviewableUpstreamDiff(['packages/chat/src/render.ts']),1)
  for(const path of ['packages/core/permission/request.ts','native/system/sandbox.rs','packages/client/product-analytics/index.ts'])
    assert.throws(()=>assertReviewableUpstreamDiff([path]),/REVIEW_REQUIRED/)
})

test('native runtime preparation leaves the installer its complete bounded budget',()=>{
  assert.equal(runtimePreparationTimeout('win32'),35*60*1000)
  assert.equal(runtimePreparationTimeout('linux'),20*60*1000)
  assert(runtimePreparationTimeout('win32')>25*60*1000)
})
test('cleanup retries boundedly and exposes failure instead of destroying an acceptance report',()=>{
  const completed=[]
  const removed=[]
  assert.equal(cleanupRuntimeWorkspace('isolated',['candidate','baseline'],p=>completed.push(p),(p,opts)=>removed.push([p,opts])),true)
  assert.deepEqual(completed,['baseline','candidate'])
  assert.deepEqual(removed,[['isolated',{recursive:true,force:true,maxRetries:5,retryDelay:250}]])
  assert.equal(cleanupRuntimeWorkspace('isolated',['candidate'],()=>{throw Error('locked')},()=>{throw Error('locked')},()=>{}),false)
})
