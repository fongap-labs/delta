#!/usr/bin/env node
/**
 * Delta development-task state verifier and evidence recorder.
 *
 * Usage:
 *   node scripts/delta-task-verify.mjs [--root <dir>] [--validate]
 *   node scripts/delta-task-verify.mjs [--root <dir>] --record <task-id> [--allow-dirty] [--dry-run]
 *   node scripts/delta-task-verify.mjs [--root <dir>] --sync [--check]
 *
 * Evidence is produced only by running the commands declared on an acceptance
 * item, so a task cannot be marked passed by editing a result by hand.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  hasValidPassingEvidence,
  matchesInput,
  validateTaskState,
} from './delta-task-lib.mjs'

const defaultRoot = dirname(dirname(fileURLToPath(import.meta.url)))

/** Parse the small fixed CLI surface without a dependency. */
function parseArgs(argv) {
  const options = {
    root: defaultRoot,
    action: 'validate',
    taskId: undefined,
    isDirtyAllowed: false,
    isCheckOnly: false,
    isDryRun: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--root') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--root requires a directory')
      options.root = resolve(value)
      index += 1
    } else if (argument === '--validate') {
      options.action = 'validate'
    } else if (argument === '--record') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--record requires a task id')
      options.action = 'record'
      options.taskId = value
      index += 1
    } else if (argument === '--sync') {
      options.action = 'sync'
    } else if (argument === '--allow-dirty') {
      options.isDirtyAllowed = true
    } else if (argument === '--check') {
      options.isCheckOnly = true
    } else if (argument === '--dry-run') {
      options.isDryRun = true
    } else {
      throw new Error(`unknown argument: ${argument}`)
    }
  }
  return options
}

/** Read and parse the single task record. */
function readState(root) {
  const path = join(root, 'delta-tasks.json')
  if (!existsSync(path)) throw new Error(`delta-tasks.json not found under ${root}`)
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** Persist the task record with stable formatting. */
function writeState(root, state) {
  writeFileSync(join(root, 'delta-tasks.json'), `${JSON.stringify(state, null, 2)}\n`)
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
  return {
    headSha,
    computeInputFingerprint: inputs => inputFingerprint(root, inputs),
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
  }
}

/** Report every violation and stop when the record is not trustworthy. */
function requireValidState(state, context) {
  const violations = validateTaskState(state, context)
  if (violations.length === 0) return
  console.error('delta-task-verify: invalid task state:')
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}

/** Run declared commands and append their real results as evidence. */
function record(options) {
  const { root } = options
  const state = readState(root)
  const task = state.tasks.find(candidate => candidate.id === options.taskId)
  if (task === undefined) throw new Error(`unknown task: ${options.taskId}`)
  const context = gitContext(root)
  const dirty = git(root, ['status', '--porcelain', '--', '.', ':(exclude)delta-tasks.json'])
  if (dirty !== '' && !options.isDirtyAllowed) {
    throw new Error('working tree must be clean when recording evidence; commit or use --allow-dirty')
  }
  const environment = `${process.platform}-${process.arch} node-${process.version}`
  let hasFailure = false
  for (const acceptance of task.acceptance) {
    if (acceptance.commands.length === 0) {
      console.log(`skip ${task.id}/${acceptance.id}: no verification command declared`)
      continue
    }
    if (typeof acceptance.test_entry !== 'string' || acceptance.test_entry === '') {
      throw new Error(`${task.id}/${acceptance.id}: test_entry is required when commands are declared`)
    }
    for (const command of acceptance.commands) {
      const run = spawnSync(command, { cwd: root, shell: true, encoding: 'utf8' })
      const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
      const exitStatus = run.status ?? 1
      const result = exitStatus === 0 ? 'passed' : 'failed'
      if (result === 'failed') hasFailure = true
      acceptance.evidence.push({
        source_sha: context.headSha,
        command,
        test_entry: acceptance.test_entry,
        environment,
        exit_status: exitStatus,
        result,
        artifact_digest: `sha256:${createHash('sha256').update(output).digest('hex')}`,
        input_fingerprint: inputFingerprint(root, acceptance.inputs),
        recorded_at: new Date().toISOString(),
        pr: task.pr?.state === 'open' ? task.pr.number : null,
      })
      console.log(`${task.id}/${acceptance.id}: ${result} (${command})`)
    }
  }
  state.last_updated = new Date().toISOString()
  if (options.isDryRun) {
    console.log('delta-task-verify: dry run, evidence not written')
  } else {
    writeState(root, state)
  }
  if (hasFailure) process.exitCode = 1
}

/** Derive passed and verification_pending statuses from real evidence. */
function sync(options) {
  const { root } = options
  const state = readState(root)
  const context = gitContext(root)
  const byId = new Map(state.tasks.map(task => [task.id, task]))
  const changes = []
  let hasChanged = true
  while (hasChanged) {
    hasChanged = false
    for (const task of [...state.tasks].sort((one, other) => one.id.localeCompare(other.id))) {
      const dependenciesPassed = task.depends_on.every(dependency => byId.get(dependency)?.status === 'passed')
      const childrenPassed = state.tasks
        .filter(candidate => candidate.parent === task.id)
        .every(child => child.status === 'passed')
      const evidenceComplete = task.acceptance.length > 0
        && task.acceptance.every(acceptance => hasValidPassingEvidence(acceptance, context))
      if (task.status === 'passed' && (!evidenceComplete || !dependenciesPassed || !childrenPassed)) {
        task.status = 'verification_pending'
        changes.push(`${task.id}: passed -> verification_pending (evidence or dependencies no longer valid)`)
        hasChanged = true
      } else if (task.status !== 'passed' && task.status !== 'blocked'
        && dependenciesPassed && childrenPassed && evidenceComplete) {
        task.status = 'passed'
        changes.push(`${task.id}: ${task.status} -> passed`)
        hasChanged = true
      }
    }
  }
  if (changes.length === 0) {
    console.log('delta-task-verify: no status changes')
    return
  }
  for (const change of changes) console.log(change)
  if (options.isCheckOnly) {
    console.log('delta-task-verify: check only, statuses not written')
  } else {
    state.last_updated = new Date().toISOString()
    writeState(root, state)
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const state = readState(options.root)
  const context = gitContext(options.root)
  if (options.action === 'record') {
    requireValidState(state)
    record(options)
    return
  }
  if (options.action === 'sync') {
    requireValidState(state)
    sync(options)
    return
  }
  requireValidState(state, context)
  console.log(`delta-task-verify: schema valid, dependencies acyclic, evidence current. ${state.tasks.length} tasks verified.`)
}

try {
  main()
} catch (error) {
  console.error(`delta-task-verify: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
