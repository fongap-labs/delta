import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { assertLockIdentity, verifyArtifact } from './dsh-candidate-report.mjs'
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
test('lock requires exact immutable tag, version, source and digest',()=>{
  const lock={schema_version:1,engine:{repository:'https://github.com/deepseek-ai/deepseek-harness',ref:tag,version,commit:sha},source:{mode:'fixed-commit',tarball_integrity:integrity}}
  assert.doesNotThrow(()=>assertLockIdentity(lock,tag,version,sha))
  assert.throws(()=>assertLockIdentity(lock,tag,version,'b'.repeat(40)),/mismatch/)
  assert.throws(()=>assertLockIdentity({...lock,source:{mode:'fixed-commit'}},tag,version,sha),/mismatch/)
})
