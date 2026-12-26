import { createHash } from 'node:crypto'
import { mkdir, open, rename, rm, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
const root = fileURLToPath(new URL('.', import.meta.url))
const lock = JSON.parse(await readFile(join(root, 'lock.json'), 'utf8'))
const { source, engine } = lock
assert.match(engine.version, /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/)
assert.match(engine.commit, /^[a-f0-9]{40}$/)
assert.equal(source.package, '@deepseek-ai/dsh')
assert.equal(source.url, `https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${engine.version}.tgz`)
assert.ok(Number.isSafeInteger(source.tarball_size_bytes) && source.tarball_size_bytes > 0 && source.tarball_size_bytes < 128 * 1024 * 1024)
const target = resolve(root, '.runtime')
await mkdir(target, { recursive: true })
const final = join(target, `dsh-${engine.version}.tgz`)
const temp = join(target, `.download-${randomUUID()}`)
let fd
try {
  const resp = await fetch(source.url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(120000) })
  assert.ok(resp.ok && resp.body, 'Runtime download failed')
  fd = await open(temp, 'wx', 0o600)
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  let total = 0
  for await (const bytes of resp.body) {
    total += bytes.byteLength
    assert.ok(total <= source.tarball_size_bytes, 'Runtime exceeds locked artifact size')
    sha256.update(bytes)
    sha512.update(bytes)
    await fd.writeFile(bytes)
  }
  assert.equal(total, source.tarball_size_bytes)
  assert.equal('sha256:' + sha256.digest('hex'), source.tarball_integrity)
  assert.equal('sha512-' + sha512.digest('base64'), source.registry_integrity)
  await fd.close()
  fd = undefined
  await rename(temp, final)
  console.log('PASS: official runtime acquired and verified. Extraction, dependency assembly and execution remain unapproved.')
} finally {
  if (fd) await fd.close()
  await rm(temp, { force: true })
}
