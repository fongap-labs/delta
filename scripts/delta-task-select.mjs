#!/usr/bin/env node
/**
 * Deterministic task selection for Delta G+ development.
 * Reads delta-tasks.json, validates it, and prints the next executable task.
 *
 * Usage:
 *   node scripts/delta-task-select.mjs [--root <dir>] [--validate] [--json]
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPhasePriorityActive, matchesInput, selectNextTask, validateTaskState } from './delta-task-lib.mjs'

const defaultRoot = dirname(dirname(fileURLToPath(import.meta.url)))

/** Parse the small fixed CLI surface without a dependency. */
function parseArgs(argv) {
  const options = { root: defaultRoot, isValidateOnly: false, isJson: false }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--root') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--root requires a directory')
      options.root = resolve(value)
      index += 1
    } else if (argument === '--validate') {
      options.isValidateOnly = true
    } else if (argument === '--json') {
      options.isJson = true
    } else {
      throw new Error(`unknown argument: ${argument}`)
    }
  }
  return options
}

/** Run one git command in the repository and return trimmed output. */
function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

/** Content identity of the acceptance inputs at HEAD, stable across squash merges. */
function inputFingerprint(root, inputs) {
  const listing = execFileSync('git', ['ls-tree', '-r', 'HEAD'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines = listing.split('\n')
    .map(line => line.split('\t'))
    .filter(parts => parts.length === 2 && inputs.some(input => matchesInput(parts[1], input)))
    .map(parts => `${parts[1]}:${parts[0].split(/\s+/)[2]}`)
    .sort()
  return `sha256:${createHash('sha256').update(lines.join('\n')).digest('hex')}`
}

/** Bind evidence validity to the current HEAD and its history. */
function gitContext(root) {
  const headSha = git(root, ['rev-parse', 'HEAD'])
  const fingerprints = new Map()
  return {
    headSha,
    computeInputFingerprint(inputs) {
      const key = JSON.stringify(inputs)
      if (!fingerprints.has(key)) fingerprints.set(key, inputFingerprint(root, inputs))
      return fingerprints.get(key)
    },
    isAncestor(ancestor, descendant) {
      try {
        git(root, ['merge-base', '--is-ancestor', ancestor, descendant])
        return true
      } catch {
        return false
      }
    },
    changedFilesSince: sha => git(root, ['diff', '--name-only', `${sha}..HEAD`])
      .split('\n')
      .filter(Boolean)
      .map(file => file.replace(/\\/g, '/')),
    readFileAtCommit: (sha, file) => execFileSync('git', ['show', `${sha}:${file}`], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim(),
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const path = join(options.root, 'delta-tasks.json')
  if (!existsSync(path)) throw new Error(`delta-tasks.json not found under ${options.root}`)
  const state = JSON.parse(readFileSync(path, 'utf8'))
  const violations = validateTaskState(state, gitContext(options.root))
  if (violations.length > 0) {
    console.error('delta-task-select: invalid task state:')
    for (const violation of violations) console.error(`  ${violation}`)
    process.exit(1)
  }
  if (options.isValidateOnly) {
    console.log(`delta-task-select: task graph valid. ${state.tasks.length} tasks loaded.`)
    return
  }
  const next = selectNextTask(state)
  if (next === null) {
    if (isPhasePriorityActive(state.tasks)) {
      console.log('delta-task-select: P1 revision is complete; centralized P1 acceptance is pending.')
    } else {
      console.log('delta-task-select: no executable task; every task is passed, blocked, or carried by an open PR.')
    }
    return
  }
  const summary = {
    task_id: next.id,
    name: next.name,
    status: next.status,
    depends_on: next.depends_on,
    acceptance: next.acceptance.map(acceptance => ({
      id: acceptance.id,
      description: acceptance.description,
      test_entry: acceptance.test_entry,
      commands: acceptance.commands,
    })),
  }
  if (options.isJson) {
    console.log(JSON.stringify(summary, null, 2))
    return
  }
  console.log(`${next.id} [${next.status}] ${next.name}`)
  for (const acceptance of summary.acceptance) {
    const command = acceptance.commands.length > 0 ? ` -> ${acceptance.commands.join('; ')}` : ''
    console.log(`  ${acceptance.id}: ${acceptance.description}${command}`)
  }
}

try {
  main()
} catch (error) {
  console.error(`delta-task-select: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
