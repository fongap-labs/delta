import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assertRealTests,assertPerformance,runtimePreparationTimeout,cleanupRuntimeWorkspace,childProcessFailureMessage,checked,runtimeSetupFailureChecks,fetchRuntimeArchive,validateRuntime} from './dsh-candidate-runtime.mjs'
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
    status:1,error:{code:'child'},stderr:'x'.repeat(1500)+'npm ERR! code \u001b[31mETIMEDOUT\u001b[0m private-path',
  })
  assert.match(message,/npm ERR! code ETIMEDOUT/)
  assert.doesNotMatch(message,/private-path|xxx/)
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

test('child diagnostics distinguish setup failures without publishing raw output',()=>{
  const secret='not-for-public-logs'
  const err=(body)=>assert.throws(()=>checked(process.execPath,['-e',body],process.cwd()),e=>{
    assert(!e.message.includes(secret))
    return true
  })
  err("console.error('unclassified "+secret+"');process.exit(1)")
  assert.throws(()=>checked(process.execPath,['-e','setInterval(()=>{},1000)'],process.cwd(),process.env,100),/PROCESS_TIMEOUT/)
  assert.throws(()=>checked(process.execPath,['-e',"console.error('Error: spawnSync node.exe ETIMEDOUT "+secret+"');process.exit(1)"],process.cwd()),e=>e.message.includes('PROCESS_TIMEOUT')&&!e.message.includes(secret))
  assert.throws(()=>checked(process.execPath,['-e',"console.error('Install root digest mismatch: "+secret+"');process.exit(1)"],process.cwd()),e=>e.message.includes('INTEGRITY_MISMATCH')&&!e.message.includes(secret))
  assert.throws(()=>checked(process.execPath,['-e',"console.error('npm error code ECONNRESET "+secret+"');process.exit(1)"],process.cwd()),e=>e.message.includes('NETWORK_FAILURE')&&!e.message.includes(secret))
})
test('setup failure records each required check as not executed, never as a runtime test failure',()=>{
  const failure=runtimeSetupFailureChecks('windows-x64','L3','PROCESS_TIMEOUT')
  assert.deepEqual(failure.map(x=>x.id),['runtime.start.windows','runtime.connection.windows','security.permissions.windows','product.regression.windows','data.compatibility.windows'])
  assert(failure.every(x=>x.status==='FAIL'&&x.required&&x.reason.includes('not executed')&&x.reason.includes('PROCESS_TIMEOUT')))
  assert.equal(runtimeSetupFailureChecks('linux-x64','L2','CHILD_FAILURE')[0].id,'runtime.candidate_build')
})

test('real validation entrypoint reports failed preparation without attempting runtime startup',async()=>{
  const root=mkdtempSync(join(tmpdir(),'dsh-failed-setup-fixture-'))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'})
  try{
    git('init','-q')
    // The real product build rejects this before fetching/installing anything.
    writeFileSync(join(root,'package.json'),'{"packageManager":"missing"}')
    git('add','package.json')
    git('-c','user.name=Fixture','-c','user.email=','-c','commit.gpgsign=false','commit','-qm','fixture')
    const ref=git('rev-parse','HEAD').trim()
    const checks=await validateRuntime({root,base:ref,head:ref,tier:'L3'})
    assert(checks.length>=5)
    assert(checks.every(x=>x.status==='FAIL'&&x.reason.includes('BUILD_CONFIGURATION')&&x.reason.includes('not executed')))
    assert.equal(git('worktree','list','--porcelain').split('worktree ').length,2)
  }finally{rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:250})}
})

test('verified runtime archive download retries transient network errors only',async()=>{
  const args=['1.0.0','digest','output']
  const network=new TypeError('fetch failed',{cause:{code:'ECONNRESET'}})
  const waits=[]
  const wait=ms=>waits.push(ms)
  let calls=0
  await fetchRuntimeArchive(...args,async(...actual)=>{
    assert.deepEqual(actual,args)
    if(++calls<3) throw network
  },wait)
  assert.equal(calls,3)
  assert.deepEqual(waits,[1000,2000])
  calls=0
  await assert.rejects(fetchRuntimeArchive(...args,async()=>{calls++;throw network},wait),/NETWORK_FAILURE/)
  assert.equal(calls,3)
  for(const error of [new Error('Artifact integrity mismatch'),new TypeError('fetch failed',{cause:{code:'CERT_HAS_EXPIRED'}})]){
    calls=0
    await assert.rejects(fetchRuntimeArchive(...args,async()=>{calls++;throw error},wait),e=>e===error)
    assert.equal(calls,1)
  }
})

import { dockerProductArgs, dockerFailureDetails } from './dsh-docker-runtime.mjs'
test('Docker acceptance runs existing real product tests with isolated read-only inputs',()=>{
  const args=dockerProductArgs({root:'/isolated/delta',runtime:'/isolated/dsh/package',cidFile:'/isolated/own.cid'})
  const value=flag=>args[args.indexOf(flag)+1]
  assert.equal(value('--network'),'none')
  assert.equal(value('--user'),'1000:1000')
  assert.equal(value('--cap-drop'),'ALL')
  assert.equal(value('--security-opt'),'no-new-privileges')
  assert(args.includes('--read-only'))
  assert(args.includes('NARB_DISABLE_NATIVE_CACHE=1'))
  assert(args.some(arg=>/^node:24\.24\.0-bookworm@sha256:[a-f0-9]{64}$/.test(arg)))
  assert(!args.includes('--privileged')&&!args.includes('--publish'))
  assert.deepEqual(args.filter(arg=>arg.startsWith('type=bind,')),[
    'type=bind,source=/isolated/delta/packages,target=/opt/delta/packages,readonly',
    'type=bind,source=/isolated/delta/resources,target=/opt/delta/resources,readonly',
    'type=bind,source=/isolated/dsh,target=/opt/dsh,readonly',
  ])
  assert.equal(args.filter(arg=>arg.endsWith('.test.mjs')).length,3)
  assert.throws(()=>dockerProductArgs({root:'/invalid,input',runtime:'/isolated/dsh/package',cidFile:'/isolated/own.cid'}),/Invalid Docker input path/)
})

test('Docker failure details retain actionable TAP codes without exposing raw output',()=>{
  const diagnostic=dockerFailureDetails([
    'unrelated output',
    'not ok 1 - run',
    '  ---',
    "  error: 'EACCES: permission denied, mkdir /opt/delta/.work'",
    "  code: 'EACCES'",
    '  stack: |',
    '    sensitive-stack',
    '  ...',
    'not ok 2 - request',
    '  ---',
    '  error: |-',
    '    Bearer confidential-key https://example.invalid/?token=secret',
    '    another confidential line',
    '  ...',
  ].join('\n'))
  assert.match(diagnostic,/EACCES: permission denied/)
  assert.match(diagnostic,/\[redacted\]/)
  assert.doesNotMatch(diagnostic,/unrelated output|confidential|sensitive-stack|example\.invalid/)
})
