import test from 'node:test'
import assert from 'node:assert/strict'
import {assertReviewedDependencySurface,assertPreparationIdentity,seedDshUpgradeLock,assertIndependentDependencyPins} from './dsh-candidate-prepare.mjs'
const integrity='sha512-'+'a'.repeat(86)+'=='
const pkg={resolved:'https://registry.npmjs.org/example/-/example-1.tgz',integrity}
const old={packages:{'':{version:'1.0.0'},'node_modules/example':pkg}}
const manifest={name:'@deepseek-ai/dsh',version:'1.1.0',dependencies:{example:'1'}}
const next={name:manifest.name,version:manifest.version,lockfileVersion:3,packages:{'':{version:manifest.version},'node_modules/example':pkg}}
const decisions={example:{decision:'KEEP'}}
test('candidate dependency resolution preserves reviewed capability and registry source',()=>{
  assert.doesNotThrow(()=>assertReviewedDependencySurface(old,next,manifest,decisions))
  assert.throws(()=>assertReviewedDependencySurface(old,{...next,packages:{...next.packages,'node_modules/new':pkg}},manifest,decisions),/new dependency/)
  assert.throws(()=>assertReviewedDependencySurface(old,next,manifest,{}),/unreviewed direct/)
  assert.throws(()=>assertReviewedDependencySurface(old,{...next,packages:{...next.packages,'node_modules/example':{...pkg,resolved:'file:../artifact'}}},manifest,decisions),/unverified/)
  assert.throws(()=>assertReviewedDependencySurface(old,{...next,version:'1.2.0'},manifest,decisions),/identity/)
})
test('cross-platform preparation report cannot be reused for another head or attempt',()=>{
  const identity={base_sha:'a'.repeat(40),head_sha:'b'.repeat(40),version:'1.1.0',commit_sha:'c'.repeat(40),run_id:'10',run_attempt:1}
  const report={...identity,schema_version:1,status:'PASS',files:{}}
  assert.doesNotThrow(()=>assertPreparationIdentity(report,identity))
  assert.throws(()=>assertPreparationIdentity({...report,head_sha:'d'.repeat(40)},identity),/snapshot mismatch/)
  assert.throws(()=>assertPreparationIdentity({...report,run_attempt:2},identity),/snapshot mismatch/)
  assert.throws(()=>assertPreparationIdentity({...report,status:'FAIL'},identity),/Invalid/)
})

test('seed resolves entire DSH family while preserving reviewed independent pins',()=>{
  const baseline={lockfileVersion:3,packages:{'':{version:'1.0.0'},'node_modules/@deepseek-ai/dsh-acp':{version:'1.0.0'},'node_modules/@deepseek-ai/dsh-acp/node_modules/zod':{version:'4.6.6'},'node_modules/example':{version:'2.0.0'}}}
  const seed=seedDshUpgradeLock(baseline)
  assert.deepEqual(Object.keys(seed.packages),['','node_modules/example'])
  assert.equal(Object.keys(baseline.packages).length,4)
  const candidate=structuredClone(baseline)
  candidate.packages['node_modules/@deepseek-ai/dsh-acp'].version='1.1.0'
  assert.doesNotThrow(()=>assertIndependentDependencyPins(baseline,candidate))
  candidate.packages['node_modules/example'].version='2.1.0'
  assert.throws(()=>assertIndependentDependencyPins(baseline,candidate),/REVIEW_REQUIRED/)
  candidate.packages['node_modules/example'].version='2.0.0'
  candidate.packages['node_modules/@deepseek-ai/dsh-acp/node_modules/zod'].version='4.7.0'
  assert.throws(()=>assertIndependentDependencyPins(baseline,candidate),/REVIEW_REQUIRED/)
})
