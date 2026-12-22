/**
 * TCP connection sampler for one Windows process tree (P8 runtime audit).
 *
 * Usage: node connection-sampler.mjs <rootPid> <outputJsonl>
 *
 * Appends one JSON line per first-seen remote endpoint owned by the root or a
 * descendant, and a `tree` line whenever the descendant set grows. The tree is
 * re-read from the process table so late engine and plugin children are
 * covered; Windows never reparents, so a pid once seen stays in the tree.
 * The parent terminates the sampler, so every observation is flushed at once
 * instead of waiting for a final summary.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const [rootPidArg, output] = process.argv.slice(2)
const rootPid = Number(rootPidArg)
if (!Number.isInteger(rootPid) || rootPid <= 0 || output === undefined) {
  console.error('usage: connection-sampler.mjs <rootPid> <outputJsonl>')
  process.exit(2)
}

const LOOPBACK = /^(?:127\.|\[::1\]|\[::ffff:127\.)/u
const LISTENER = /^(?:0\.0\.0\.0|\[::\]):0$/u
const SAMPLE_INTERVAL_MS = 250
const TREE_REFRESH_TICKS = 4

const tree = new Set([rootPid])
const endpoints = new Set()
const startedAt = Date.now()

/** Live `pid ppid` rows of the process table. */
function processTable() {
  const output = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
  { encoding: 'utf8', timeout: 10_000, windowsHide: true })
  return output.split('\n')
    .map(line => line.trim().match(/^(\d+)\s+(\d+)$/u))
    .filter(match => match !== null)
    .map(match => [Number(match[1]), Number(match[2])])
}

/** Grow the descendant set until no new child is reachable. */
function growTree() {
  const before = tree.size
  const rows = processTable()
  let added = true
  while (added) {
    added = false
    for (const [pid, parent] of rows) {
      if (!tree.has(pid) && tree.has(parent)) {
        tree.add(pid)
        added = true
      }
    }
  }
  if (tree.size !== before) emit({ kind: 'tree', size: tree.size, pids: [...tree].sort((one, other) => one - other) })
}

/** TCP rows as local/remote/state/pid records. */
function tcpRows() {
  const output = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 10_000, windowsHide: true })
  const rows = []
  for (const line of output.split('\n')) {
    const match = line.trim().match(/^TCP\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)$/u)
    if (match !== null) rows.push({ local: match[1], remote: match[2], state: match[3], pid: Number(match[4]) })
  }
  return rows
}

/** Append one observation line immediately so a hard kill loses nothing. */
function emit(entry) {
  appendFileSync(output, `${JSON.stringify({ atMs: Date.now() - startedAt, ...entry })}\n`)
}

emit({ kind: 'start', rootPid })
let tick = 0
for (;;) {
  if (tick % TREE_REFRESH_TICKS === 0) growTree()
  for (const row of tcpRows()) {
    if (!tree.has(row.pid) || LISTENER.test(row.remote)) continue
    const key = `${row.pid}|${row.remote}`
    if (endpoints.has(key)) continue
    endpoints.add(key)
    emit({ kind: 'endpoint', loopback: LOOPBACK.test(row.remote), ...row })
  }
  tick += 1
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SAMPLE_INTERVAL_MS)
}
