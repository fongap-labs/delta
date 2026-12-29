import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const read = file => readFileSync(file, 'utf8')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const version = JSON.parse(read('engine/lock.json')).engine.version
const folder = join('engine', 'dsh-patches', version)
const manifestPath = join(folder, 'manifest.json')
const manifest = JSON.parse(read(manifestPath))
const target = '@deepseek-ai/dsh-api-session-controller'
const file = '05-session-operations.json'
const input = process.argv[2]
if (!input) throw new Error('Expected the original locked install root')
const original = read(join(input, 'node_modules', target, 'lib/index.js'))
const previous = manifest.patches.find(entry => entry.file === file)
if (previous && hash(original) !== JSON.parse(read(join(folder, file))).files[0].baseline_sha256) {
  throw new Error('Session controller changed; review the new baseline before rebasing')
}
const sources = [
  'packages/delta-core/src/contract.mjs',
  'packages/delta-core/src/security.mjs',
  'packages/delta-core/src/events.mjs',
  'packages/delta-adapter-dsh/src/history.mjs',
  'packages/delta-adapter-dsh/src/web-events.mjs',
  'packages/delta-core/src/session-operations.mjs',
  'packages/delta-adapter-dsh/src/web-session.mjs',
]
const implementation = sources.map(path => {
  let content = read(path).replaceAll('\r\n', '\n')
    .replace(/^import .*$/gm, '')
    .replace(/^export (function|class|const) /gm, '$1 ')
  if (path.endsWith('session-operations.mjs')) {
    // The embedded Web binding exposes native controller methods only; core-only resume stays outside the patch.
    const coreMethodsDeclaration = "const CORE_SESSION_METHODS = Object.freeze([...sessionMethods, 'resumeSession'])\n"
    if (content.split(coreMethodsDeclaration).length !== 2) {
      throw new Error('Expected one core-only resume operation declaration')
    }
    content = content.replace(coreMethodsDeclaration, 'const CORE_SESSION_METHODS = Object.freeze([...sessionMethods])\n')
  }
  return content
}).join('\n')
const anchor = 'await this.commands.initialize();'
const edits = [
  {
    find: 'import { Service } from "@deepseek-ai/cordis";',
    replace: 'import { Service } from "@deepseek-ai/cordis";\nimport { pathToFileURL } from "node:url";',
  },
  {
    find: anchor,
    replace: `const deltaProductSessionOperations = this.ctx.get("deltaProductSessionOperations");
\t\t\tif (deltaProductSessionOperations) {
\t\t\t\tthis.sessionOperations = bindWebSession(this, deltaProductSessionOperations);
\t\t\t} else if (process.env.DELTA_WEB_PRODUCT_ENTRYPOINT) {
\t\t\t\tconst { createDshWebProductRuntime } = await import(pathToFileURL(process.env.DELTA_WEB_PRODUCT_ENTRYPOINT).href);
\t\t\t\tthis.deltaProductSessionRuntime = await createDshWebProductRuntime(this);
\t\t\t\tthis.sessionOperations = bindWebSession(this, this.deltaProductSessionRuntime.operations);
\t\t\t\tthis.ctx.effect(() => async () => { await this.deltaProductSessionRuntime?.stop(); }, "delta-product-session-runtime");
\t\t\t} else if (process.env.DELTA_DESKTOP_NATIVE === "1") {
\t\t\t\tthrow new Error("Delta Desktop ProductCore session adapter is not configured");
\t\t\t} else {
\t\t\t\tthis.sessionOperations = bindWebSession(this);
\t\t\t}
\t\t\t${anchor}`,
  },
  { find: 'export { ApiSessionNotFound,', replace: `${implementation}\nexport { ApiSessionNotFound,` },
]
const operations = {
  'listState.list': 'listSessions', 'listState.searchStream': 'searchSessions',
  'commands.create': 'createSession', 'commands.prompt': 'submitPrompt', 'commands.cancel': 'cancel',
  'commands.rename': 'renameSession', 'commands.selectModel': 'selectModel', 'commands.fork': 'forkSession',
  'commands.attachment': 'getAttachment', 'commands.updateQueue': 'updateQueue', 'commands.resumeQueue': 'resumeQueue',
  'historyController.events': 'historyPage', 'historyController.observeEvent': 'observeEvent',
  'historyController.observeProjections': 'observeProjections', 'historyController.projections': 'projections',
  'stateController.state': 'getSession', 'stateController.observeState': 'observeState',
  'stateController.wait': 'wait', 'webController.follow': 'follow', 'controlState.control': 'control',
}
for (const [from, to] of Object.entries(operations)) {
  edits.push({ find: `this.${from}(`, replace: `this.sessionOperations.${to}(` })
}
let result = original
for (const { find, replace } of edits) {
  if (result.split(find).length !== 2) throw new Error(`Expected one occurrence: ${find}`)
  result = result.replace(find, () => replace)
}
const identity = { order: 5, patch_id: `dsh-session-${version}-operations-05` }
const encode = data => `${JSON.stringify(data, null, 2)}\n`
const patch = encode({
  schema_version: 1, ...identity, target, version,
  reason: 'Route the native session surface through the in-process ProductCore and one replaceable adapter without changing its Remote protocol.',
  risk: 'Keep authorization, prompt validation, cancellation and streaming in the original invocation scope; require the full 20-operation contract when a provider is injected; fail desktop startup if its configured provider cannot load.',
  impact: 'No new Remote or event, second process, persistence or UI; non-Delta Web launches without the desktop provider retain the upstream controller path.',
  upstream_status: 'not-submitted',
  exit_condition: 'Remove when the native Remote binds directly to a stable replaceable product interface.',
  tests: ['web-session.test.mjs', 'verify-dsh-web-profile.mjs', 'Windows desktop smoke'],
  files: [{ path: 'lib/index.js', baseline_sha256: hash(original), patched_sha256: hash(result), edits }],
})
const entry = { ...identity, file, sha256: hash(patch), target, target_version: version }
if (process.argv.includes('--write')) {
  if (!previous && manifest.patches.some(item => item.order >= identity.order)) throw new Error('Patch order conflict')
  manifest.patches = [...manifest.patches.filter(item => item.file !== file), entry].sort((left, right) => left.order - right.order)
  writeFileSync(join(folder, file), patch)
  writeFileSync(manifestPath, encode(manifest))
} else if (previous?.sha256 !== hash(patch) || read(join(folder, file)) !== patch) {
  throw new Error('Session patch is out of date')
}
console.log(`Session operations: ${Object.keys(operations).length}; digest: ${entry.sha256}`)
