/** Trusted base only; produce data, never write a GitHub branch or execute an upstream lifecycle script.
 * Linux resolves the dependency lock; Windows independently installs the same lock and confirms patch bytes.
 * The final PREPARE artifact is consumed by Action Worker, not an L1-L3 approval.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, lstatSync } from 'node:fs'
import { dirname, join, win32 } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { assertLockIdentity, verifyArtifact, readTrustedPatchSet } from './dsh-candidate-report.mjs'
import { hashInstallTree } from '../../scripts/dsh-runtime-integrity.mjs'

const root = fileURLToPath(new URL('../../',import.meta.url))
const sha = /^[0-9a-f]{40}$/
const hex = data => createHash('sha256').update(data).digest('hex')
const digest = data => 'sha256:'+hex(data)
const serialize = value => JSON.stringify(value,null,2)+'\n'
const git = args => execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024})
const read = path => readFileSync(join(root,path),'utf8')
// Use the npm CLI packaged with the pinned Node on Windows. Killing cmd.exe
// on timeout does not terminate its npm child, which can keep extracting into
// the temporary tree while cleanup runs. No shell or candidate lifecycle scripts.
export function npmPreparationCommand(args,platform=process.platform,nodeExecutable=process.execPath) {
  if(platform==='win32') return {
    executable:nodeExecutable,
    args:[win32.join(win32.dirname(nodeExecutable),'node_modules','npm','bin','npm-cli.js'),...args],
    timeout:25*60*1000,
  }
  return {executable:'npm',args,timeout:15*60*1000}
}
const npm = (args,cwd) => {
  const command=npmPreparationCommand(args)
  if(process.platform==='win32'&&!lstatSync(command.args[0]).isFile()) throw new Error('Pinned Node npm CLI unavailable')
  execFileSync(command.executable,command.args,{cwd,stdio:'inherit',timeout:command.timeout,
    killSignal:'SIGKILL',env:{...process.env,npm_config_cache:join(dirname(cwd),'npm-cache')}})
}
// Keep the original installation failure visible even if Windows temporarily
// locks a file. A cleanup failure on a successful preparation still fails closed.
export function removePreparationWorkspace(workspace,failed,remove=rmSync,report=console.error) {
  try {remove(workspace,{recursive:true,force:true,maxRetries:5,retryDelay:250})}
  catch(error) {
    if(!failed) throw error
    report('Preparation workspace cleanup also failed: '+String(error))
  }
}
const flags=['--ignore-scripts','--omit=dev','--no-audit','--no-fund','--registry=https://registry.npmjs.org/','--fetch-retries=1']
const nameSet = lock => new Set(Object.keys(lock.packages??{}).filter(Boolean).map(path=>path.split('node_modules/').at(-1)))
// Resolve the DSH release family atomically; retain exact independent dependency pins.
const isDshFamilyPath = path => /(?:^|\/)node_modules\/@deepseek-ai\/dsh(?:-|\/|$)/.test(path)
const isDshFamilyLeaf = path => /^@deepseek-ai\/dsh(?:-|$)/.test(path.split('node_modules/').at(-1))
export function seedDshUpgradeLock(previous) {
  if(previous?.lockfileVersion!==3 || !previous.packages?.['']) throw new Error('Invalid baseline dependency lock')
  const next=structuredClone(previous)
  for(const path of Object.keys(next.packages)) if(isDshFamilyPath(path)) delete next.packages[path]
  return next
}
export function assertIndependentDependencyPins(previous,candidate) {
  const paths=new Set([...Object.keys(previous.packages),...Object.keys(candidate.packages)])
  const changed=[...paths].filter(path=>path&&!isDshFamilyLeaf(path)&&
    JSON.stringify(previous.packages[path])!==JSON.stringify(candidate.packages[path]))
  if(changed.length) throw new Error('REVIEW_REQUIRED: independent dependency pins changed: '+changed.join(', '))
}
export function assertReviewedDependencySurface(previous, candidate, manifest, decisions) {
  if(candidate.name!=='@deepseek-ai/dsh' || candidate.version!==manifest.version ||
      candidate.lockfileVersion!==3 || candidate.packages?.['']?.version!==manifest.version) throw new Error('Candidate dependency lock identity mismatch')
  const previousNames=nameSet(previous)
  const unknown= [...nameSet(candidate)].filter(name=>!previousNames.has(name))
  if(unknown.length) throw new Error('REVIEW_REQUIRED: new dependency packages: '+unknown.join(', '))
  for(const name of Object.keys(manifest.dependencies??{})) {
    if(!Object.hasOwn(decisions,name)) throw new Error('REVIEW_REQUIRED: unreviewed direct capability '+name)
  }
  for(const [path,entry] of Object.entries(candidate.packages??{})) {
    if(!path) continue
    if(!path.startsWith('node_modules/') || path.includes('\\') || path.split('/').includes('..') || typeof entry.resolved!=='string' || !entry.resolved.startsWith('https://registry.npmjs.org/') ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity??'')) throw new Error('REVIEW_REQUIRED: unverified package source or integrity')
  }
  assertIndependentDependencyPins(previous,candidate)
}
export function assertPreparationIdentity(report, expected) {
  for(const key of ['base_sha','head_sha','version','commit_sha','run_id','run_attempt']) {
    if(report?.[key]!==expected[key]) throw new Error('PREPARE snapshot mismatch: '+key)
  }
  if(report.schema_version!==1 || report.status!=='PASS' || !report.files || typeof report.files!=='object') throw new Error('Invalid PREPARE report')
}
export async function downloadArchive(version,expected,output) {
  await verifyArtifact(version,expected)
  const res=await fetch(`https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${version}.tgz`,{redirect:'error',signal:AbortSignal.timeout(60000)})
  if(!res.ok || !res.body) throw new Error('Registry download failed')
  const chunks=[];let length=0
  for await(const part of res.body) { length+=part.length;if(length>32*1024*1024) throw new Error('Archive exceeds bound');chunks.push(Buffer.from(part)) }
  const bytes=Buffer.concat(chunks)
  if(digest(bytes)!==expected) throw new Error('Archive changed between verification and download')
  writeFileSync(output,bytes,{flag:'wx'})
}
export function extractVerifiedArchive(archive,install) {
  const tar=process.platform==='win32'?'tar.exe':'tar'
  const options={encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024}
  const files=execFileSync(tar,['-tf',archive],options).trim().split(/\r?\n/)
  if(!files.length || files.some(path=>!path.startsWith('package/') || path.includes('\\') || path.split('/').includes('..') || path.includes(':'))) throw new Error('Unsafe archive path')
  const detail=execFileSync(tar,['-tvf',archive],options).trim().split(/\r?\n/)
  if(detail.some(line=>!/^[-d]/.test(line))) throw new Error('Unsupported archive entry type')
  execFileSync(tar,['-xf',archive,'-C',install],{timeout:120000,stdio:'inherit'})
  const manifest=readFileSync(join(install,'package','package.json'))
  writeFileSync(join(install,'package.json'),manifest,{flag:'wx'})
  return manifest
}
async function main() {
  const env=process.env
  const base=env.DSH_TARGET_BASE_SHA,head=env.DSH_TARGET_HEAD_SHA,version=env.DSH_CANDIDATE_VERSION,commit=env.DSH_CANDIDATE_SHA,tag=env.DSH_CANDIDATE_TAG
  if(![base,head,commit,env.GITHUB_WORKFLOW_SHA].every(value=>sha.test(value??'')) ||
      base!==env.GITHUB_WORKFLOW_SHA || git(['rev-parse','HEAD']).trim()!==base ||
      env.DSH_TIER!=='PREPARE' || env.GITHUB_REPOSITORY!=='fongap-labs/delta' ||
      !/^[1-9][0-9]*$/.test(env.DSH_TARGET_PR_NUMBER??'') ||
      !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID??'') || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ATTEMPT??'') ||
      !env.DSH_REPORT_PATH || !['linux','win32'].includes(process.platform) || process.arch!=='x64') throw new Error('Invalid trusted preparation context')
  if(git(['diff','--no-renames','--name-status',base,head,'--']).trim()!=='M\tengine/lock.json') throw new Error('Preparation requires lock-only draft')
  const baseline=JSON.parse(git(['show',base+':engine/lock.json']))
  const candidateRaw=git(['show',head+':engine/lock.json'])
  const candidate=JSON.parse(candidateRaw)
  assertLockIdentity(candidate,tag,version,commit)
  if(baseline.engine.version===version) throw new Error('Preparation requires new version')
  const identity={schema_version:1,status:'PASS',base_sha:base,head_sha:head,version,commit_sha:commit,run_id:env.GITHUB_RUN_ID,run_attempt:Number(env.GITHUB_RUN_ATTEMPT)}
  const workspace=mkdtempSync(join(tmpdir(),'dsh-prepare-'))
  let failed=false
  try {
    const install=join(workspace,'install')
    mkdirSync(install)
    const artifact=join(workspace,'dsh.tgz')
    await downloadArchive(version,candidate.source.tarball_integrity,artifact)
    const manifestBytes=extractVerifiedArchive(artifact,install)
    const manifest=JSON.parse(manifestBytes)
    if(manifest.name!=='@deepseek-ai/dsh'||manifest.version!==version) throw new Error('Archive manifest identity mismatch')
    const oldLock=read(`engine/dsh-dependencies/${baseline.engine.version}/package-lock.json`)
    const dependencyPath=`engine/dsh-dependencies/${version}/package-lock.json`
    const decisions=JSON.parse(read('engine/upstream-decisions.json'))
    if(decisions.upstreamTag!==baseline.engine.ref) throw new Error('Baseline decisions are not bound to the baseline release')
    const inputs=JSON.parse(read('engine/runtime-inputs.json'))
    const archiveDigest=candidate.source.tarball_integrity
    if(Object.hasOwn(inputs,archiveDigest)) throw new Error('Candidate archive already has input data; review required')
    let linuxReport
    if(process.platform==='linux'){
      writeFileSync(join(install,'package-lock.json'),serialize(seedDshUpgradeLock(JSON.parse(oldLock))))
      npm(['install','--package-lock-only',...flags],install)
    } else {
      if(!env.DSH_PREPARE_LINUX_REPORT) throw new Error('Missing exact Linux report')
      linuxReport=JSON.parse(readFileSync(env.DSH_PREPARE_LINUX_REPORT,'utf8'))
      assertPreparationIdentity(linuxReport,identity)
      writeFileSync(join(install,'package-lock.json'),linuxReport.files[dependencyPath])
    }
    const dependencyRaw=readFileSync(join(install,'package-lock.json'),'utf8')
    assertReviewedDependencySurface(JSON.parse(oldLock),JSON.parse(dependencyRaw),manifest,decisions.decisions)
    npm(['ci',...flags],install)
    if(readFileSync(join(install,'package-lock.json'),'utf8')!==dependencyRaw) throw new Error('npm changed immutable candidate lock')
    const treeDigest='sha256:'+hashInstallTree(install).sha256
    const lockPath=join(workspace,'lock.json');writeFileSync(lockPath,candidateRaw)
    const trusted=readTrustedPatchSet(base,baseline,candidate)
    const files={[dependencyPath]:dependencyRaw,'engine/upstream-decisions.json':serialize({...decisions,upstreamTag:tag})}
    // Apply the reviewed set, or plan the next set from the locked baseline.
    const patchDir=trusted?join(root,'engine/dsh-patches',version):join(workspace,'patches')
    const patchCommand=trusted?'apply-dsh-patches.mjs':'check-dsh-patch-upgrade.mjs'
    const patchArgs=trusted
      ? ['--patches',patchDir,'--output',join(workspace,'patch-verified')]
      : ['--from',baseline.engine.version,'--out-dir',patchDir,'--write']
    let patchReport
    try {
      const output=execFileSync(process.execPath,[join(root,'scripts',patchCommand),'--source',join(install,'node_modules'),
        '--lock',lockPath,...patchArgs],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','inherit'],timeout:120000})
      patchReport=JSON.parse(output)
      if(patchReport.status!=='PASS'||!Array.isArray(patchReport.rules)) throw new Error('Incomplete patch preparation report')
    } catch (error) {
      if(error.stdout) process.stderr.write(error.stdout)
      throw error
    }
    if(trusted){
      Object.assign(files,trusted.files)
    }else{
      const prefix=`engine/dsh-patches/${version}/`
      for(const name of readdirSync(patchDir).sort()){
        if(!/^[0-9A-Za-z][0-9A-Za-z._-]*\.json$/.test(name)||!lstatSync(join(patchDir,name)).isFile()) throw new Error('Unexpected generated patch entry')
        files[prefix+name]=readFileSync(join(patchDir,name),'utf8')
      }
    }
    const manifestDigest=digest(manifestBytes)
    if(process.platform==='linux'){
      inputs[archiveDigest]={package_manifest_sha256:manifestDigest,install_tree_sha256:treeDigest}
    } else {
      const linuxInputs=JSON.parse(linuxReport.files['engine/runtime-inputs.json'])
      const linux=linuxInputs[archiveDigest]
      if(linux?.package_manifest_sha256!==manifestDigest || !/^sha256:[0-9a-f]{64}$/.test(linux?.install_tree_sha256??'')) throw new Error('Linux manifest or tree digest invalid')
      for(const [path,raw] of Object.entries(files)) if(linuxReport.files[path]!==raw) throw new Error('Linux and Windows prepared inputs differ: '+path)
      if(Object.keys(linuxReport.files).length!==Object.keys(files).length+1) throw new Error('Unexpected Linux report files')
      inputs[archiveDigest]={package_manifest_sha256:manifestDigest,install_tree_sha256:treeDigest,install_tree_sha256_by_platform:{'linux-x64':linux.install_tree_sha256,'windows-x64':treeDigest}}
    }
    files['engine/runtime-inputs.json']=serialize(inputs)
    mkdirSync(dirname(env.DSH_REPORT_PATH),{recursive:true})
    writeFileSync(env.DSH_REPORT_PATH,serialize({...identity,files,patch_rules:patchReport.rules}),{flag:'wx'})
    console.log('Prepared version-specific DSH inputs for '+process.platform+'; not a product acceptance.')
  }catch(error){failed=true;throw error}
  finally{removePreparationWorkspace(workspace,failed)}
}
if(import.meta.main) await main()
