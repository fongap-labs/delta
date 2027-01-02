import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

// Files staged at the root of both the CLI tree and the Electron archive.
export const desktopAppFiles = Object.freeze([
  'main.mjs', 'electron-main.mjs', 'external-links.mjs', 'desktop-runtime.mjs', 'preload.cjs', 'application-runtime.mjs', 'host-contract.mjs',
])

// SHA-256 of the official Node win-x64 ZIP root LICENSE with LF line endings.
export const nodeLicensePin = Object.freeze({
  version: '24.24.0',
  sha256: '0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b',
})

export function readNodeLicense(path, version) {
  const bytes = readFileSync(path)
  const digest = createHash('sha256').update(bytes.toString('utf8').replace(/\r\n/g, '\n')).digest('hex')
  if (version !== nodeLicensePin.version || digest !== nodeLicensePin.sha256) {
    throw new Error(`DELTA_VERIFY_NODE_LICENSE_MISMATCH version=${version} sha256=${digest} path=${path}`)
  }
  return bytes
}

export const requiredChecksumMembers = Object.freeze([
  'Delta.exe',
  'App/delta.exe',
  'App/resources/app.asar',
  'App/resources/ui/ui-manifest.json',
  'App/resources/ui/host/delta-ui-host/src/index.mjs',
  'App/resources/dsh/product/delta-adapter-dsh/src/headless-main.mjs',
  'App/runtime/LICENSE',
  'App/LICENSE',
  'App/LICENSES.chromium.html',
  'Other/THIRD_PARTY_NOTICES.md',
  'Other/VERSION.json',
])

export function assertRequiredChecksumMembers(seen) {
  for (const required of requiredChecksumMembers) {
    if (!seen.has(required)) throw new Error(`DELTA_VERIFY_CHECKSUM_REQUIRED:${required}`)
  }
}

export async function checkChecksums(root) {
  const manifestPath = `${root}/Other/SHA256SUMS.txt`
  const lines = readFileSync(manifestPath, 'utf8').split(/\r?\n/).filter(Boolean)
  if (lines.length < 10) throw new Error('DELTA_VERIFY_CHECKSUM_MANIFEST_TOO_SMALL')
  const seen = new Set()
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  const entries = []
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line)
    if (!match) throw new Error('DELTA_VERIFY_CHECKSUM_FORMAT')
    const [, expected, rawMember] = match
    const member = rawMember.replaceAll('\\', '/')
    const allowed = member === 'Delta.exe' || /^(App|Other)\/[^/].*$/.test(member)
    if (!allowed) throw new Error('DELTA_VERIFY_CHECKSUM_MEMBER_PATH')
    if (seen.has(member)) throw new Error('DELTA_VERIFY_CHECKSUM_DUPLICATE')
    seen.add(member)
    const path = resolve(root, ...member.split('/'))
    if (isAbsolute(member) || relative(root, path).startsWith('..') || !path.startsWith(prefix)) {
      throw new Error('DELTA_VERIFY_CHECKSUM_ESCAPE')
    }
    entries.push({ member, expected, path })
  }
  assertRequiredChecksumMembers(seen)
  function visit(directory, prefix) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const member = `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        visit(resolve(directory, entry.name), member)
      } else if (entry.isFile()) {
        if (member === 'Other/SHA256SUMS.txt') continue
        if (!seen.has(member)) throw new Error(`DELTA_VERIFY_CHECKSUM_UNEXPECTED_FILE:${member}`)
      } else {
        throw new Error(`DELTA_VERIFY_CHECKSUM_UNSUPPORTED_ENTRY:${member}`)
      }
    }
  }
  visit(resolve(root, 'App'), 'App')
  visit(resolve(root, 'Other'), 'Other')
  let next = 0
  async function worker() {
    for (;;) {
      const index = next++
      if (index >= entries.length) return
      const entry = entries[index]
      const info = await stat(entry.path).catch(() => null)
      if (!info || !info.isFile()) throw new Error('DELTA_VERIFY_CHECKSUM_MISSING_FILE')
      const bytes = await readFile(entry.path)
      const actual = createHash('sha256').update(bytes).digest('hex')
      if (actual !== entry.expected) throw new Error(`DELTA_VERIFY_CHECKSUM_MISMATCH:${entry.member}`)
    }
  }
  await Promise.all(Array.from({ length: 32 }, () => worker()))
  return seen.size
}
