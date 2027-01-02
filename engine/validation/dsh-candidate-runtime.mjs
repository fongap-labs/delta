/** Real product acceptance. Never publish, write a branch, or use a live model/key. */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { downloadArchive } from './dsh-candidate-prepare.mjs'
import { npmRuntimeCommand } from '../../scripts/npm-runtime-command.mjs'
import { runDockerProduct } from './dsh-docker-runtime.mjs'

const platform=process.platform==='win32'?'windows-x64':'linux-x64'
const cleanEnv=extra=>{
  const env={}
  const allowed=/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|LANG|LC_[A-Z_]+|CI|RUNNER_TEMP|HTTP_PROXY|HTTPS_PROXY|NO_PROXY)$/i
  for(const [key,value] of Object.entries(process.env)) if(allowed.test(key)) env[key]=value
  return {...env,...extra}
}
// Classify only recognized diagnostics. Child output may contain paths or secrets.
function failureCategory(text) {
  if (/Install root digest mismatch|Official tarball digest mismatch|manifest digest mismatch|\bEINTEGRITY\b/i.test(text)) return 'INTEGRITY_MISMATCH'
  if (/\bETIMEDOUT\b/i.test(text)) return 'PROCESS_TIMEOUT'
  if (/\bERR_CHILD_PROCESS_STDIO_MAXBUFFER\b/i.test(text)) return 'OUTPUT_LIMIT'
  if (/\b(?:ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|E429|E503)\b/i.test(text)) return 'NETWORK_FAILURE'
  if (/\b(?:ENOSPC|ENOMEM|EDQUOT)\b/i.test(text)) return 'RESOURCE_EXHAUSTED'
  if (/\b(?:EACCES|EPERM|EBUSY)\b/i.test(text)) return 'FILESYSTEM_FAILURE'
  if (/Missing pinned pnpm|Pinned Node npm CLI unavailable/i.test(text)) return 'BUILD_CONFIGURATION'
  return 'CHILD_FAILURE'
}
export function childProcessFailureMessage(args,result){
  const step=args[0]==='scripts/prepare-dsh-runtime.mjs'?'Strict runtime preparation':
    args[0]==='scripts/product-types.mjs'?'Product type build':
    args.includes('--frozen-lockfile')?'Product dependency installation':'Child process'
  const stderr=typeof result.stderr==='string'?result.stderr.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g,''):''
  const category=failureCategory([result.error?.code,stderr].join('\n'))
  const code=/npm (?:ERR!|error) code (E[A-Z0-9_]{1,40})\b/.exec(stderr.slice(-1200))?.[1]
  const detail=code&&failureCategory(code)!=='CHILD_FAILURE'?`; npm ERR! code ${code}`:''
  return `${step} failed (exit ${result.status??'unavailable'}; ${category}${detail}).`
}
class ChildProcessFailure extends Error {}
function setupCategory(error){
  return error instanceof ChildProcessFailure?error.message:failureCategory(String(error?.message??error))
}
export function checked(command,args,cwd,env=cleanEnv({}),timeout=20*60*1000){
  const result=spawnSync(command,args,{cwd,env,encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer:16*1024*1024})
  if(result.error||result.status!==0) throw new ChildProcessFailure(childProcessFailureMessage(args,result))
  return result.stdout
}
export function assertRealTests(output,minimum){
  const count=name=>Number(new RegExp(`^# ${name} (\\d+)$`,'m').exec(output)?.[1]??NaN)
  const total=count('tests'),passed=count('pass')
  if(!Number.isInteger(total)||total<minimum||passed!==total||count('fail')!==0||count('skipped')!==0||count('cancelled')!==0||count('todo')!==0) throw new Error('Real product test suite incomplete, failed, or skipped')
  return total
}
const suite={
  connection:['packages/delta-runtime/test/acp-runtime.test.mjs'],
  permissions:['packages/delta-runtime/test/acp-local-model.test.mjs'],
  product:['packages/delta-adapter-dsh/test/dsh-integration.test.mjs','packages/delta-adapter-dsh/test/web-product-kernel.test.mjs'],
  compatibility:['packages/delta-adapter-dsh/test/web-product-kernel-restart.test.mjs'],
}
function runTests(root,runtime,files,minimum,extra={}){
  const start=performance.now()
  const out=checked(process.execPath,['--test','--test-reporter=tap','--test-concurrency=1',...files],root,
    cleanEnv({DELTA_DSH_CANDIDATE_ROOT:runtime,...extra}),10*60*1000)
  return {tests:assertRealTests(out,minimum),milliseconds:Math.round(performance.now()-start)}
}
function check(id,status,layer,reason=null,checkPlatform=platform){return {id,layer,platform:checkPlatform,required:true,status,error_code:status==='PASS'?null:'PRODUCT_ACCEPTANCE_FAILED',reason}}
export function runtimeSetupFailureChecks(checkPlatform,tier,category){
  const suffix=checkPlatform==='linux-x64'?'linux':'windows'
  const reason=`Candidate runtime preparation failed (${category}); native tests not executed.`
  const required=[]
  if(suffix==='linux') required.push(['runtime.candidate_build','L2'])
  required.push(['runtime.start.'+suffix,'L2'],['runtime.connection.'+suffix,'L2'])
  if(tier==='L3'){
    required.push(['security.permissions.'+suffix,'L3'],['product.regression.'+suffix,'L3'],['data.compatibility.'+suffix,'L3'])
    if(suffix==='linux') required.push(['performance.regression.linux','L3'])
  }
  return required.map(([id,layer])=>check(id,'FAIL',layer,reason,checkPlatform))
}
export function median(values){
  if(values.length!==3||values.some(x=>!Number.isFinite(x)||x<=0))throw new Error('Three finite timings required')
  return [...values].sort((a,b)=>a-b)[1]
}
export function assertPerformance(baseline,candidate){
  const b=median(baseline),c=median(candidate)
  // Same executor, cold disposable homes, paired runs. Limit a sustained regression to 25%, with a 500 ms noise floor.
  if(c>Math.max(b*1.25,b+500))throw new Error(`Cold ACP suite regression: baseline ${b} ms; candidate ${c} ms`)
  return {baseline_ms:b,candidate_ms:c}
}
function buildProduct(target){
  // Older benchmarks can still carry their runnable entrypoints in Git.
  if(existsSync(join(target,'packages/delta-runtime/src/index.mjs'))) return
  const {packageManager}=JSON.parse(readFileSync(join(target,'package.json'),'utf8'))
  if(!/^pnpm@\d+\.\d+\.\d+$/.test(packageManager)) throw new Error('Missing pinned pnpm for product build')
  const install=directory=>{
    const args=['exec','--yes',`--package=${packageManager}`,'--','pnpm','install','--frozen-lockfile','--ignore-scripts']
    const command=npmRuntimeCommand(args)
    checked(command.executable,command.args,directory,cleanEnv({}),command.timeout)
  }
  install(target)
  install(join(target,'apps/desktop'))
  checked(process.execPath,['scripts/product-types.mjs','--write'],target)
}
// The strict runtime itself owns a bounded installer process. Do not kill
// its parent before the installer deadline and filesystem cleanup complete.
export function runtimePreparationTimeout(platformName=process.platform) {
  return (platformName==='win32'?35:20)*60*1000
}
export function cleanupRuntimeWorkspace(temp,worktrees,removeWorktree,remove=rmSync,report=console.error) {
  let cleaned=true
  for(const worktree of [...worktrees].reverse()){
    try {removeWorktree(worktree)} catch {cleaned=false;report('Temporary worktree cleanup failed.')}
  }
  try {remove(temp,{recursive:true,force:true,maxRetries:5,retryDelay:250})}
  catch {cleaned=false;report('Temporary runtime workspace cleanup failed.')}
  return cleaned
}
// Retry only transient transport failures. Each attempt revalidates both digests
// and the registry identity before downloadArchive creates the output file.
export async function fetchRuntimeArchive(version,integrity,path,download=downloadArchive,wait=delay){
  for(let attempt=1;;attempt++){
    try{return await download(version,integrity,path)}
    catch(error){
      const code=error?.cause?.code
      const transient=error?.name==='TimeoutError'||
        (error instanceof TypeError&&['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','ENETUNREACH',
          'EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET'].includes(code))
      if(!transient) throw error
      if(attempt===3) throw new ChildProcessFailure('Runtime archive download failed (NETWORK_FAILURE).')
      console.warn('Transient runtime archive download failure. Retrying verified download.')
      await wait(attempt*1000)
    }
  }
}
export async function validateRuntime({root,base,head,tier,archives}){
  const temp=mkdtempSync(join(tmpdir(),'dsh-runtime-validation-'))
  const worktrees=[]
  const checks=[]
  const runGit=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024,env:cleanEnv({})})
  async function prepare(ref,label){
    const target=join(temp,label)
    runGit(['worktree','add','--detach',target,ref])
    worktrees.push(target)
    buildProduct(target)
    // The report verified these job-local archives before product preparation.
    // Strict preparation rechecks this archive against this worktree's lock.
    const tarball=archives[label]
    const output=join(temp,label+'-strict')
    const report=checked(process.execPath,['scripts/prepare-dsh-runtime.mjs','--output',output,'--tarball',tarball,'--cache-dir',join(temp,label+'-cache')],target,cleanEnv({}),runtimePreparationTimeout())
    if(JSON.parse(report).status!=='PASS')throw new Error('Strict runtime preparation did not pass')
    return {root:target,runtime:join(output,'package')}
  }
  const attempt=async(id,layer,fn)=>{
    try {const result=await fn();console.log(id,JSON.stringify(result??{}));checks.push(check(id,'PASS',layer));return true}
    catch(error){console.error(id,String(error?.message??error).slice(0,300));checks.push(check(id,'FAIL',layer,'Real product acceptance failed.'));return false}
  }
  try{
    let candidate
    try{candidate=await prepare(head,'candidate')}
    catch(error){
      const category=setupCategory(error)
      console.error('Runtime preparation failed:',category)
      checks.push(...runtimeSetupFailureChecks(platform,tier,category))
      return checks
    }
    if(platform==='linux-x64')checks.push(check('runtime.candidate_build','PASS','L2'))
    const suffix=platform==='linux-x64'?'linux':'windows'
    const start=await attempt('runtime.start.'+suffix,'L2',()=>runTests(candidate.root,candidate.runtime,suite.connection,3))
    checks.push(check('runtime.connection.'+suffix,start?'PASS':'FAIL','L2',start?null:'Real ACP lifecycle did not pass.'))
    if(tier==='L3'){
      await attempt('security.permissions.'+suffix,'L3',()=>runTests(candidate.root,candidate.runtime,suite.permissions,1))
      await attempt('product.regression.'+suffix,'L3',()=>{
        const native=runTests(candidate.root,candidate.runtime,suite.product,3)
        if(suffix!=='linux') return native
        const dockerTests=assertRealTests(runDockerProduct(candidate.root,candidate.runtime),5)
        return {...native,docker:{platform:'linux-x64',tests:dockerTests}}
      })
      let baseline
      try{baseline=await prepare(base,'baseline')}catch(error){
        const category=setupCategory(error)
        console.error('Baseline runtime preparation failed:',category)
        const reason=`Baseline runtime preparation failed (${category}); comparison tests not executed.`
        checks.push(check('data.compatibility.'+suffix,'FAIL','L3',reason))
        if(platform==='linux-x64')checks.push(check('performance.regression.linux','FAIL','L3',reason))
        return checks
      }
      await attempt('data.compatibility.'+suffix,'L3',()=>runTests(candidate.root,candidate.runtime,suite.compatibility,1,{DELTA_DSH_BASELINE_ROOT:baseline.runtime}))
      if(platform==='linux-x64')await attempt('performance.regression.linux','L3',()=>{
        const before=[],after=[]
        for(let i=0;i<3;i++){
          before.push(runTests(baseline.root,baseline.runtime,suite.connection,3).milliseconds)
          after.push(runTests(candidate.root,candidate.runtime,suite.connection,3).milliseconds)
        }
        console.log('Paired cold ACP timings',JSON.stringify({before,after}))
        return assertPerformance(before,after)
      })
    }
    return checks
  }finally{
    const cleaned=cleanupRuntimeWorkspace(temp,worktrees,worktree=>runGit(['worktree','remove','--force',worktree]))
    if(!cleaned) checks.push(check('runtime.cleanup.'+(platform==='linux-x64'?'linux':'windows'),'FAIL','L2','Temporary runtime cleanup failed.'))
  }
}
