/** Keyless diagnostic: wait 15s after portable App launch and inspect workspace storage. */
import { spawn, execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const app = 'D:\\900 AIWork\\910 GitHub\\outputs\\Delta-v1-win-x64-p1\\App\\Delta.exe'
const store = 'D:\\900 AIWork\\910 GitHub\\outputs\\Delta-v1-win-x64-p1\\Data\\Home\\storages\\workspace.json'
const child = spawn(app, [], { stdio: 'ignore', windowsHide: true })
await new Promise(resolve => setTimeout(resolve, 15000))
try {
  const state = JSON.parse(readFileSync(store, 'utf8'))
  console.log('after 15s global', JSON.stringify(state.global).slice(0, 300))
  console.log('workspaces', JSON.stringify(state.tables?.workspaces).slice(0, 200))
} catch (error) {
  console.log('read error', String(error))
}
try {
  execSync(`taskkill /T /F /PID ${child.pid}`, { stdio: 'ignore' })
} catch {
  // process may already have exited
}
