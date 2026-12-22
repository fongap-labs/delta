/**
 * Memory/Research source audit (R01, G93-A01).
 *
 * Asserts the recorded ownership facts of the split plugins instead of
 * trusting the narrative audit: package manifests, the service names and
 * injections, every storage domain and table, configuration defaults, the
 * public Memory surface Research may import, and the assembly points that
 * mount both plugins. Memory must carry no Research source; Research must not
 * reach into Memory's private implementation.
 *
 * The G87 baseline is recorded honestly: Memory has no test files, so the
 * office-owned suite cannot stand in for Memory or Research behavior.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const MEMORY = 'packages/delta/memory'
const RESEARCH = 'packages/delta/research'

const MEMORY_PEER_DEPENDENCIES = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-storage-domain',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-user-approval',
  '@deepseek-ai/dsh-workspace',
]
const RESEARCH_PEER_DEPENDENCIES = [
  '@delta/memory',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-storage-domain',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-user-approval',
  '@deepseek-ai/dsh-workspace',
]
const MEMORY_SOURCE_FILES = [
  'envelope.ts', 'experience-tools.ts', 'experience.ts', 'guards.ts', 'index.ts',
  'knowledge-tools.ts', 'knowledge.ts', 'workspace-memory-tools.ts',
]
const MEMORY_LOCALE_FILES = ['en-US.json', 'en.json', 'zh-CN.json', 'zh.json']
const RESEARCH_SOURCE_FILES = ['index.ts', 'research-tools.ts', 'research.ts']
const RESEARCH_LOCALE_FILES = ['en-US.json', 'zh-CN.json']
/** The public Memory surface Research consumes: the guards subpath and the root. */
const RESEARCH_MEMORY_IMPORTS = /^@delta\/memory(?:\/guards)?$/

const readText = path => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n')
const readJson = path => JSON.parse(readText(path))
const filesUnder = path => {
  if (!existsSync(join(ROOT, path))) return []
  return readdirSync(join(ROOT, path), { recursive: true })
    .map(file => `${path}/${String(file).replace(/\\/g, '/')}`)
    .sort()
}
const sameSet = (actual, expected) =>
  actual.length === expected.length && [...actual].sort().every((value, index) => value === [...expected].sort()[index])

const results = []
function check(id, ok, detail) {
  results.push({ id, ok })
  console.log(`research-source-audit: ${id} ${ok ? 'passed' : 'FAILED'}: ${detail}`)
}

// ── Memory manifest ─────────────────────────────────────────────────────────
const memoryManifest = readJson(`${MEMORY}/package.json`)
check('memory-private', memoryManifest.private === true && memoryManifest.name === '@delta/memory',
  `name=${memoryManifest.name} private=${String(memoryManifest.private)}`)
check('memory-peers', sameSet(Object.keys(memoryManifest.peerDependencies ?? {}), MEMORY_PEER_DEPENDENCIES),
  Object.keys(memoryManifest.peerDependencies ?? {}).join(', '))
check('memory-zod', typeof memoryManifest.dependencies?.zod === 'string',
  `runtime dependency zod=${String(memoryManifest.dependencies?.zod)}`)
check('memory-locale-export', memoryManifest.exports?.['./locale/*.json'] === './src/locale/*.json',
  'locale JSON stays a declared public subpath')

// ── Memory sources ─────────────────────────────────────────────────────────
const memoryTs = filesUnder(`${MEMORY}/src`).filter(file => file.endsWith('.ts'))
const memoryLocale = filesUnder(`${MEMORY}/src/locale`)
check('memory-source-inventory', sameSet(memoryTs, MEMORY_SOURCE_FILES.map(file => `${MEMORY}/src/${file}`)),
  `${memoryTs.length} TypeScript sources`)
check('memory-locale-inventory', sameSet(memoryLocale, MEMORY_LOCALE_FILES.map(file => `${MEMORY}/src/locale/${file}`)),
  `${memoryLocale.length} locale files`)
const memoryIndex = readText(`${MEMORY}/src/index.ts`)
check('memory-locale-no-research', !/research/iu.test(readText(`${MEMORY}/src/locale/en-US.json`) + readText(`${MEMORY}/src/locale/zh-CN.json`)),
  'research locale strings are owned by Research, not Memory')
check('memory-service', /super\(ctx, 'delta-memory'\)/u.test(memoryIndex), "service name 'delta-memory'")
check('memory-inject', /static inject = \['tools', 'storageDomain', 'workspaceRegistry', 'approval'\]/u.test(memoryIndex),
  'tools, storageDomain, workspaceRegistry, approval')
for (const domain of ['delta_memory', 'delta_knowledge', 'delta_experience']) {
  check(`memory-domain-${domain}`, new RegExp(`name: '${domain}'`, 'u').test(memoryIndex), 'version 1')
}
check('memory-tables', /memories: domainTable/u.test(memoryIndex)
  && (memoryIndex.match(/entries: domainTable/gu) ?? []).length === 2,
  'delta_memory.memories plus one entries table per optional domain')
check('memory-config-defaults', /config\.enableKnowledge === true/u.test(memoryIndex)
  && /config\.enableExperience === true/u.test(memoryIndex),
  'enableKnowledge/enableExperience default to false')
check('memory-no-research-domain', !/delta_research|researchDomain/u.test(memoryIndex),
  'the research domain is not opened by the Memory service')
const memoryImplementation = memoryTs.map(readText).join('\n')
check('memory-no-research-source', !/research/iu.test(memoryImplementation),
  'no Research source, tool or import remains in Memory TypeScript')
const guards = readText(`${MEMORY}/src/guards.ts`)
check('memory-guard-exports',
  ['approvalExec', 'approvalText', 'boundedString', 'requireWorkspace', 'requestApproval', 'serialize']
    .every(name => new RegExp(`export (?:async )?function ${name}\\b`, 'u').test(guards)),
  'the guards Research imports are exported from guards.ts')
check('memory-guards-subpath',
  memoryManifest.exports?.['./guards']?.default === './lib/types/guards.js'
  && !/from '\.\/guards\.ts'/u.test(memoryIndex),
  'guards are reached through the declared ./guards subpath, not the plugin entry')

// ── Research manifest and sources ─────────────────────────────────────────
const researchManifest = readJson(`${RESEARCH}/package.json`)
check('research-private', researchManifest.private === true && researchManifest.name === '@delta/research',
  `name=${researchManifest.name} private=${String(researchManifest.private)}`)
check('research-peers', sameSet(Object.keys(researchManifest.peerDependencies ?? {}), RESEARCH_PEER_DEPENDENCIES),
  Object.keys(researchManifest.peerDependencies ?? {}).join(', '))
const researchTs = filesUnder(`${RESEARCH}/src`).filter(file => file.endsWith('.ts'))
check('research-source-inventory', sameSet(researchTs, RESEARCH_SOURCE_FILES.map(file => `${RESEARCH}/src/${file}`)),
  `${researchTs.length} TypeScript sources`)
const researchLocale = filesUnder(`${RESEARCH}/src/locale`)
check('research-locale-inventory', sameSet(researchLocale, RESEARCH_LOCALE_FILES.map(file => `${RESEARCH}/src/locale/${file}`)),
  `${researchLocale.length} locale files`)
check('research-locale-export', researchManifest.exports?.['./locale/*.json'] === './src/locale/*.json',
  'Research locale JSON is a declared public subpath')
const researchIndex = readText(`${RESEARCH}/src/index.ts`)
check('research-service', /super\(ctx, 'delta-research'\)/u.test(researchIndex), "service name 'delta-research'")
check('research-domain', /name: 'delta_research'/u.test(researchIndex)
  && /claims: domainTable/u.test(researchIndex),
  'delta_research version 1 owns the claims table')
check('research-config-default', /config\.enableResearch !== false/u.test(researchIndex),
  'enableResearch defaults to enabled when the plugin is mounted')
const researchImplementation = researchTs.map(readText).join('\n')
const specifiers = [...researchImplementation.matchAll(/from '([^']+)'/gu)].map(match => match[1])
const memorySpecifiers = specifiers.filter(specifier => specifier === '@delta/memory' || specifier.startsWith('@delta/memory/'))
check('research-memory-imports-public', memorySpecifiers.length > 0
  && memorySpecifiers.every(specifier => RESEARCH_MEMORY_IMPORTS.test(specifier)),
  memorySpecifiers.join(', '))
check('research-locale-local', specifiers.includes('./locale/en-US.json') && specifiers.includes('./locale/zh-CN.json'),
  'Research reads its own locale resources')
check('research-no-relative-memory', !specifiers.some(specifier => specifier.includes('../memory')),
  'Research never imports Memory by relative path')

// ── Assembly points ────────────────────────────────────────────────────────
const webAppAssembly = readText('packages/bundle/web-app/cordis.patch.yml')
check('assembly-web-memory', /- id: delta-memory\n\s*name: '@delta\/memory'\n\s*disabled: true/u.test(webAppAssembly),
  'the web bundle mounts Memory as a disabled row')
check('assembly-web-research', /- id: delta-research\n\s*name: '@delta\/research'\n\s*disabled: true/u.test(webAppAssembly),
  'the web bundle mounts Research as an independent disabled row')
check('assembly-knowledge-example',
  /@delta\/memory/u.test(readText('apps/cli/config/examples/knowledge.yml'))
  && /enableKnowledge: true/u.test(readText('apps/cli/config/examples/knowledge.yml')),
  'knowledge.yml enables the knowledge domain through Memory')
check('assembly-experience-example',
  /@delta\/memory/u.test(readText('apps/cli/config/examples/experience.yml'))
  && /enableExperience: true/u.test(readText('apps/cli/config/examples/experience.yml')),
  'experience.yml enables the experience domain through Memory')
check('assembly-capabilities-example',
  /packages\/delta\/memory\/src\/index\.ts/u.test(readText('apps/cli/config/examples/delta-capabilities.yml'))
  && /enableKnowledge: true\n\s*enableExperience: true/u.test(readText('apps/cli/config/examples/delta-capabilities.yml')),
  'delta-capabilities.yml mounts both optional Memory domains')

// ── Baseline ownership ────────────────────────────────────────────────────
check('baseline-ownership',
  !existsSync(join(ROOT, MEMORY, 'tests'))
  && filesUnder(`${RESEARCH}/tests`).some(file => file.endsWith('.spec.ts')),
  'Memory has no test files; the G87 office suite is not Memory/Research evidence, and Research owns its schema test')

const failed = results.filter(result => !result.ok)
console.log(`research-source-audit: ${results.length - failed.length}/${results.length} ownership facts passed`)
if (failed.length > 0) process.exitCode = 1
