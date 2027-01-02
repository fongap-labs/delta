import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const read = file => readFileSync(file, 'utf8')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const target = '@deepseek-ai/dsh-client-shortcuts'
const lock = JSON.parse(read('apps/web/ui.lock.json'))
const version = lock.packages.find(pkg => pkg.name === target)?.version
const manifestPath = 'apps/web/ui-patches.json'
const manifest = JSON.parse(read(manifestPath))
const previous = manifest.patches.find(patch => patch.target === target && patch.version === version)
if (!previous) throw new Error('The UI shortcut package must have a reviewed patch baseline')
const input = process.argv[2]
if (!input) throw new Error('Expected the original locked install root')
const original = read(join(input, 'node_modules', target, 'lib/client.js'))
if (hash(original) !== previous.files[0].baseline_sha256) {
  throw new Error('Shortcut client changed; review the UI lock before rebasing')
}
const find = 'const persistence=new ShortcutPersistence({read:()=>window.localStorage.getItem(SHORTCUT_STORAGE_KEY),write:raw=>{window.localStorage.setItem(SHORTCUT_STORAGE_KEY,raw)}},`web`,platform,true,publish);'
const replace = 'const bridge=window.deltaDesktop;const persistentBridge=bridge&&typeof bridge.readShortcutConfig===`function`&&typeof bridge.writeShortcutConfig===`function`;const persistence=new ShortcutPersistence({read:()=>persistentBridge?bridge.readShortcutConfig():window.localStorage.getItem(SHORTCUT_STORAGE_KEY),write:async raw=>{if(persistentBridge){if(!await bridge.writeShortcutConfig(raw))throw new Error(`desktop shortcut write failed`)}else window.localStorage.setItem(SHORTCUT_STORAGE_KEY,raw)}},`web`,platform,true,publish);'
if (original.split(find).length !== 2) throw new Error('Shortcut storage anchor is not unique')
const result = original.replace(find, () => replace)
const file = { path: 'lib/client.js', baseline_sha256: hash(original), patched_sha256: hash(result), edits: [{ find, replace }] }
if (process.argv.includes('--write')) {
  previous.files = [file]
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
} else if (previous.files[0].patched_sha256 !== file.patched_sha256) {
  throw new Error('The UI shortcut storage patch is out of date')
}
console.log(`UI shortcut storage: digest ${file.patched_sha256}`)
