import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function verifyUiComposition(modules, lock) {
  if (!Array.isArray(lock.entries) || new Set(lock.entries).size !== lock.entries.length) throw new Error('Invalid UI composition entries.')
  for (const id of lock.entries) if (!lock.packages.find(pkg => pkg.name === id)?.client) throw new Error(`UI composition has no client: ${id}`)
  const creator = readFileSync(join(modules, '@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js'), 'utf8')
  if (!creator.includes('agentPreset:`standard`') || creator.includes('agentPreset:`cordis`')) throw new Error('UI must select the approved standard preset.')
  const source = readFileSync(join(modules, '@deepseek-ai/dsh-api-remotes/lib/client.js'), 'utf8')
  const definitions = new Map([...source.matchAll(/const (TYPERT_REMOTE(?:\$\d+)?)=createTypertRemoteInfo\(\{package:`([^`,]+)`/g)].map(match => [match[1], match[2]]))
  const start = source.indexOf('for(const contribution of[')
  const end = source.indexOf('])disposers.push(await ctx.remote.$mount(contribution))', start)
  if (start < 0 || end < 0) throw new Error('UI Remote assembly is missing.')
  const actual = [...source.slice(start, end).matchAll(/\bTYPERT_REMOTE[$\w]*/g)].map(match => definitions.get(match[0])).sort()
  if (!Array.isArray(lock.approved_remote_packages) || JSON.stringify(actual) !== JSON.stringify([...lock.approved_remote_packages].sort())) throw new Error('UI Remote assembly differs from the approved allowlist.')
}
