import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const read = file => readFileSync(file, 'utf8')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const version = JSON.parse(read('engine/lock.json')).engine.version
const folder = join('engine', 'dsh-patches', version)
const manifestPath = join(folder, 'manifest.json')
const manifest = JSON.parse(read(manifestPath))
const target = '@deepseek-ai/dsh-client-shortcuts'
const file = '07-desktop-shortcut-storage.json'
const input = process.argv[2]
if (!input) throw new Error('Expected the original locked install root')
const original = read(join(input, 'node_modules', target, 'lib/client.js'))
const previous = manifest.patches.find(entry => entry.file === file)
if (previous && hash(original) !== JSON.parse(read(join(folder, file))).files[0].baseline_sha256) {
  throw new Error('Shortcut client changed; review the new baseline before rebasing')
}
const find = 'const persistence=new ShortcutPersistence({read:()=>window.localStorage.getItem(SHORTCUT_STORAGE_KEY),write:raw=>{window.localStorage.setItem(SHORTCUT_STORAGE_KEY,raw)}},`web`,platform,true,publish);'
const replace = 'const bridge=window.deltaDesktop;const persistentBridge=bridge&&typeof bridge.readShortcutConfig===`function`&&typeof bridge.writeShortcutConfig===`function`;const persistence=new ShortcutPersistence({read:()=>persistentBridge?bridge.readShortcutConfig():window.localStorage.getItem(SHORTCUT_STORAGE_KEY),write:async raw=>{if(persistentBridge){if(!await bridge.writeShortcutConfig(raw))throw new Error(`desktop shortcut write failed`)}else window.localStorage.setItem(SHORTCUT_STORAGE_KEY,raw)}},`web`,platform,true,publish);'
if (original.split(find).length !== 2) throw new Error('Shortcut storage anchor is not unique')
const result = original.replace(find, () => replace)
const identity = { order: 7, patch_id: `dsh-client-${version}-desktop-shortcut-storage-07` }
const encode = data => `${JSON.stringify(data, null, 2)}\n`
const patch = encode({
  schema_version: 1, ...identity, target, version,
  reason: 'Persist native keybindings through Delta desktop IPC because random loopback ports change browser localStorage origins.',
  risk: 'Only the existing shortcuts storage adapter falls back to the authenticated desktop bridge; native browser localStorage behavior is unchanged without the bridge.',
  impact: 'No new UI, protocol method, process or network exposure; desktop host stores one size-bounded JSON file under Data/Home.',
  upstream_status: 'not-submitted',
  exit_condition: 'Remove when upstream exposes an origin-independent desktop shortcut storage adapter.',
  tests: ['native-settings-smoke.mjs', 'desktop-runtime.test.mjs'],
  files: [{ path: 'lib/client.js', baseline_sha256: hash(original), patched_sha256: hash(result), edits: [{ find, replace }] }],
})
const entry = { ...identity, file, sha256: hash(patch), target, target_version: version }
if (process.argv.includes('--write')) {
  if (!previous && manifest.patches.some(item => item.order >= identity.order)) throw new Error('Patch order conflict')
  manifest.patches = [...manifest.patches.filter(item => item.file !== file), entry].sort((left, right) => left.order - right.order)
  writeFileSync(join(folder, file), patch)
  writeFileSync(manifestPath, encode(manifest))
} else if (previous?.sha256 !== hash(patch) || read(join(folder, file)) !== patch) {
  throw new Error('Desktop shortcut storage patch is out of date')
}
console.log(`Desktop shortcut storage: digest ${entry.sha256}`)
