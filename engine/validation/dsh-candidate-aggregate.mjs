/** Join the two native reports from one trusted workflow attempt; never turn a failed or missing report green. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export function aggregateReports(linux,windows){
  if(!['L2','L3'].includes(linux?.tier)||linux.tier!==windows?.tier||
      linux.schema_version!=='1.0'||windows.schema_version!=='1.0')throw new Error('Tier/schema mismatch')
  for(const field of ['target','upstream','baseline','candidate'])if(!same(linux[field],windows[field]))throw new Error('Report snapshot mismatch: '+field)
  for(const field of ['run_id','run_attempt','workflow_ref','verifier_sha','policy_digest','test_digest'])
    if(linux.execution?.[field]!==windows.execution?.[field])throw new Error('Report execution mismatch: '+field)
  if(!same(linux.resource_usage?.os_matrix,['linux-x64'])||!same(windows.resource_usage?.os_matrix,['windows-x64']))throw new Error('Report platform mismatch')
  const checks=new Map()
  for(const report of [linux,windows]){
    const platform=report.resource_usage.os_matrix[0],seen=new Set()
    for(const check of report.checks??[]){
      if(seen.has(check.id))throw new Error('Duplicate check in native report')
      seen.add(check.id)
      if(check.layer!=='L1'&&check.platform!==platform)throw new Error('Incorrect platform evidence')
      if(checks.has(check.id)){
        const prior=checks.get(check.id)
        if(check.layer!=='L1'||prior.layer!=='L1')throw new Error('Duplicate platform check')
        if(prior.status==='PASS'&&check.status!=='PASS')checks.set(check.id,check)
      }else checks.set(check.id,check)
    }
  }
  const values=[...checks.values()]
  const overall_status=linux.overall_status==='PASS'&&windows.overall_status==='PASS'&&values.every(x=>x.status==='PASS')?'PASS':
    values.some(x=>x.status==='FAIL')||linux.overall_status==='FAIL'||windows.overall_status==='FAIL'?'FAIL':'BLOCKED'
  return {...linux,overall_status,checks:values,blocking_reasons:[...new Set(values.filter(x=>x.status!=='PASS').map(x=>x.error_code).filter(Boolean))],
    resource_usage:{os_matrix:['linux-x64','windows-x64'],duration_seconds:null,runner_minutes:null},generated_at:new Date().toISOString()}
}
if(import.meta.main){
  const [linux,windows,out]=process.argv.slice(2)
  if(!linux||!windows||!out)throw new Error('Missing native report paths')
  const report=aggregateReports(JSON.parse(readFileSync(linux,'utf8')),JSON.parse(readFileSync(windows,'utf8')))
  mkdirSync(dirname(out),{recursive:true})
  writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  if(report.overall_status!=='PASS')process.exitCode=1
}
