import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const lock = JSON.parse(await readFile(new URL('./lock.json', import.meta.url), 'utf8'))
const path = process.argv[2]
assert.ok(path, 'Usage: node engine/verify-runtime.mjs <downloaded official tarball>')
assert.equal(lock.source.package, '@deepseek-ai/dsh')
assert.equal(lock.source.url, `https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${lock.engine.version}.tgz`)
assert.match(lock.engine.commit, /^[a-f0-9]{40}$/)
const bytes = await readFile(path)
assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), lock.source.tarball_integrity)
assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), lock.source.registry_integrity)
console.log('PASS: locked official runtime artifact integrity (not execution or distribution acceptance)')
