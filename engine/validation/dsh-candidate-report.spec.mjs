import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertLockIdentity, verifyArtifact, assertTrustedPatchReview, assertReviewableUpstreamDiff, assertCandidateDataPaths, readDshDigestInput } from './dsh-candidate-report.mjs'
import { downloadArchive } from './dsh-candidate-prepare.mjs'
const version='0.4.0-rc.1',tag='dsh-v'+version,sha='a'.repeat(40),bytes=Buffer.from('artifact fixture')
const integrity='sha256:'+createHash('sha256').update(bytes).digest('hex')
const meta={name:'@deepseek-ai/dsh',version,dist:{tarball:`https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${version}.tgz`,integrity:'sha512-'+createHash('sha512').update(bytes).digest('base64')}}
const fetchMock=async url=>url.endsWith('.tgz')?new Response(bytes):Response.json(meta)
test('artifact hash is verified against official registry integrity and lock',async()=>{
  assert.equal(await verifyArtifact(version,integrity,fetchMock),integrity)
  await assert.rejects(verifyArtifact(version,'sha256:'+'b'.repeat(64),fetchMock),/integrity mismatch/)
})
test('artifact redirects or unexpected package identities fail closed',async()=>{
  await assert.rejects(verifyArtifact(version,integrity,async()=>Response.json({...meta,name:'other'})),/identity mismatch/)
  await assert.rejects(verifyArtifact(version,integrity,async url=>url.endsWith('.tgz')?new Response('altered'):Response.json(meta)),/integrity mismatch/)
})
test('preparation persists only the archive bytes that were verified',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'delta-dsh-archive-'))
  const output=join(dir,'dsh.tgz')
  try{
    await assert.rejects(downloadArchive(version,'sha256:'+'b'.repeat(64),output,fetchMock),/integrity mismatch/)
    assert.equal(existsSync(output),false)
    const requests=[]
    const verified=await downloadArchive(version,integrity,output,async(url,options)=>{
      assert.equal(options.redirect,'error')
      requests.push(url)
      return fetchMock(url)
    })
    assert.equal(verified,integrity)
    assert.deepEqual(requests,[`https://registry.npmjs.org/@deepseek-ai%2Fdsh/${version}`,meta.dist.tarball])
    assert.deepEqual(readFileSync(output),bytes)
    await assert.rejects(downloadArchive(version,integrity,output,fetchMock),{code:'EEXIST'})
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('lock requires exact immutable tag, version, source and digest',()=>{
  const lock={schema_version:1,engine:{repository:'https://github.com/deepseek-ai/deepseek-harness',ref:tag,version,commit:sha},source:{mode:'fixed-commit',tarball_integrity:integrity}}
  assert.doesNotThrow(()=>assertLockIdentity(lock,tag,version,sha))
  assert.throws(()=>assertLockIdentity(lock,tag,version,'b'.repeat(40)),/mismatch/)
  assert.throws(()=>assertLockIdentity({...lock,source:{mode:'fixed-commit'}},tag,version,sha),/mismatch/)
})

test('a pre-reviewed patch cohort is immutable and bound to the exact source pair and digest',()=>{
  const baseline={engine:{version:'1.0.0',commit:'a'.repeat(40)}}
  const candidate={engine:{version:'1.1.0',ref:'dsh-v1.1.0',commit:'b'.repeat(40)},source:{tarball_integrity:'sha256:'+'c'.repeat(64)}}
  const source_diff_sha256='sha256:'+'d'.repeat(64)
  const reviewed_source={baseline_commit:baseline.engine.commit,candidate_commit:candidate.engine.commit,artifact_digest:candidate.source.tarball_integrity,source_diff_sha256}
  const manifest={schema_version:1,engine:candidate.engine.ref,version:candidate.engine.version,rebased_from:baseline.engine.version,patches:[{}],reviewed_source}
  assert.deepEqual(assertTrustedPatchReview(manifest,baseline,candidate),reviewed_source)
  assert.throws(()=>assertTrustedPatchReview(manifest,baseline,{...candidate,engine:{...candidate.engine,commit:'e'.repeat(40)}}),/REVIEW_REQUIRED/)
  assert.throws(()=>assertReviewableUpstreamDiff(['packages/security/test.ts']),/REVIEW_REQUIRED/)
  assert.equal(assertReviewableUpstreamDiff(['packages/security/test.ts'],reviewed_source,source_diff_sha256),1)
  assert.throws(()=>assertReviewableUpstreamDiff(['packages/security/test.ts'],reviewed_source,'sha256:'+'0'.repeat(64)),/REVIEW_REQUIRED/)
  const data='M\tengine/lock.json\nM\tengine/runtime-inputs.json\nM\tengine/upstream-decisions.json\nA\tengine/dsh-dependencies/1.1.0/package-lock.json'
  assert.equal(assertCandidateDataPaths(data,'1.1.0',true).length,4)
  assert.throws(()=>assertCandidateDataPaths(data,'1.1.0'),/Incomplete/)
  assert.throws(()=>assertCandidateDataPaths(data+'\nA\tengine/dsh-patches/1.1.0/manifest.json','1.1.0',true),/Unexpected/)
})

test('shared validation digest input is independent of checkout line endings but rejects changed content',()=>{
  const dir=mkdtempSync(join(tmpdir(),'delta-dsh-digest-'))
  const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'})
  try{
    git('init','-q')
    git('config','core.autocrlf','false')
    const source='first\nsecond\n'
    writeFileSync(join(dir,'input.txt'),source)
    git('add','input.txt')
    git('-c','user.name=Test','-c','user.email=','-c','commit.gpgsign=false','commit','-qm','fixture')
    const verifier=git('rev-parse','HEAD').trim()
    assert.equal(readDshDigestInput(verifier,'input.txt',dir),source)
    writeFileSync(join(dir,'input.txt'),source.replaceAll('\n','\r\n'))
    assert.equal(readDshDigestInput(verifier,'input.txt',dir),source)
    writeFileSync(join(dir,'input.txt'),'first\r\nchanged\r\n')
    assert.throws(()=>readDshDigestInput(verifier,'input.txt',dir),/differs from verifier/)
    assert.throws(()=>readDshDigestInput('invalid','input.txt',dir),/Invalid verifier SHA/)
  }finally{rmSync(dir,{recursive:true,force:true})}
})
