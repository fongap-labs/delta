import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const lock = JSON.parse(readFileSync(new URL('./lock.json', import.meta.url), 'utf8'))
const policy = JSON.parse(readFileSync(new URL('./rebuild-policy.json', import.meta.url), 'utf8'))
const bytes = readFileSync(new URL('../' + lock.probe.lockfile, import.meta.url))
assert.equal(createHash('sha256').update(bytes).digest('hex'), lock.probe.lock_sha256)
const packages = JSON.parse(bytes).packages
const decisions = policy.upstream_decisions.decisions
assert.equal(packages[''].dependencies[lock.source.package], lock.engine.version)
const root = packages['node_modules/' + lock.source.package]
assert.equal(root.resolved, lock.source.url)
assert.equal(root.integrity, lock.source.registry_integrity)
const packageName = path => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
function resolve(base, dependency) {
  for (let current = base; current;) {
    const candidate = current + '/node_modules/' + dependency
    if (packages[candidate]) return candidate
    const idx = current.lastIndexOf('/node_modules/')
    if (idx === -1) break
    current = current.slice(0, idx)
  }
  const fallback = 'node_modules/' + dependency
  return packages[fallback] ? fallback : null
}
function closure(name) {
  const seen = new Set(), missing = new Set(), pending = ['node_modules/' + name]
  while (pending.length) {
    const current = pending.pop()
    if (seen.has(current)) continue
    assert.ok(packages[current], 'Missing closure root ' + current)
    seen.add(current)
    const info = packages[current]
    for (const dependency of Object.keys({ ...info.dependencies, ...info.optionalDependencies, ...info.peerDependencies })) {
      const path = resolve(current, dependency)
      if (path) pending.push(path)
      else missing.add(dependency)
    }
  }
  const rejected = [...seen].filter(path => decisions[packageName(path)]?.decision === 'REJECT').map(packageName).sort()
  return { nodes: seen.size, rejected, unresolved: [...missing].sort() }
}
const report = Object.fromEntries([
  lock.source.package,
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-acp-app',
  '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-web-app'
].map(name => [name, closure(name)]))
assert.ok(report[lock.source.package].rejected.length > 0, 'Unexpected policy/digest disagreement')
console.log(JSON.stringify(report, null, 2))
console.error('R0 probe lock is not a production lock; rejected packages require audited assembly.')
