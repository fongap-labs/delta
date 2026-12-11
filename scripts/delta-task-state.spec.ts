import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const scripts = import.meta.dirname
const verifyScript = join(scripts, 'delta-task-verify.mjs')
const selectScript = join(scripts, 'delta-task-select.mjs')

interface Evidence {
  source_sha: string
  command: string
  test_entry: string
  environment: string
  exit_status: number
  result: 'passed' | 'failed'
  artifact_digest: string | null
  recorded_at: string
  pr: number | null
}

interface Acceptance {
  id: string
  description: string
  test_entry: string | null
  commands: string[]
  inputs: string[]
  evidence: Evidence[]
}

interface Task {
  id: string
  name: string
  depends_on: string[]
  parent?: string
  status: string
  pr: { number: number; state: 'open' | 'merged' | 'closed' } | null
  blocked_reason: string | null
  acceptance: Acceptance[]
}

interface TaskState {
  schema_version: number
  repository: string
  target_branch: string
  created_at: string
  last_updated: string
  tasks: Task[]
}

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'delta-task-'))
  roots.push(root)
  return root
}

function run(script: string, args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function git(root: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function initRepo(root: string): void {
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'delta-task@example.com'])
  git(root, ['config', 'user.name', 'Delta Task Test'])
  writeFileSync(join(root, 'input.ts'), 'export const value = 1\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'init'])
}

function headSha(root: string): string {
  return git(root, ['rev-parse', 'HEAD'])
}

function commitAll(root: string, message: string): void {
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', message])
}

function acceptance(overrides: Partial<Acceptance> = {}): Acceptance {
  return {
    id: 'T01-A01',
    description: 'behavior is verified',
    test_entry: 'inline',
    commands: ['node -e "process.exit(0)"'],
    inputs: [],
    evidence: [],
    ...overrides,
  }
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 'T01',
    name: 'test task',
    depends_on: [],
    status: 'pending',
    pr: null,
    blocked_reason: null,
    acceptance: [acceptance()],
    ...overrides,
  }
}

function state(tasks: Task[]): TaskState {
  return {
    schema_version: 2,
    repository: 'https://github.com/fongap-labs/delta',
    target_branch: 'dev',
    created_at: '2026-12-11T00:00:00.000Z',
    last_updated: '2026-12-11T00:00:00.000Z',
    tasks,
  }
}

function writeState(root: string, value: TaskState): void {
  writeFileSync(join(root, 'delta-tasks.json'), `${JSON.stringify(value, null, 2)}\n`)
}

function readState(root: string): TaskState {
  return JSON.parse(readFileSync(join(root, 'delta-tasks.json'), 'utf8')) as TaskState
}

function validEvidence(root: string, overrides: Partial<Evidence> = {}): Evidence {
  return {
    source_sha: headSha(root),
    command: 'node -e "process.exit(0)"',
    test_entry: 'inline',
    environment: 'test',
    exit_status: 0,
    result: 'passed',
    artifact_digest: null,
    recorded_at: '2026-12-11T00:00:00.000Z',
    pr: null,
    ...overrides,
  }
}

describe('delta task state validation', () => {
  it('accepts a consistent record', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task({ status: 'in_progress' })]))
    const result = run(verifyScript, ['--root', root, '--validate'], root)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('1 tasks verified')
  })

  it('rejects duplicate task ids', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task(), task()]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('duplicate task id: T01')
  })

  it('rejects an unknown dependency', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task({ depends_on: ['T99'] })]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('depends on unknown task T99')
  })

  it('rejects a dependency cycle', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([
      task({ id: 'T01', depends_on: ['T02'] }),
      task({ id: 'T02', depends_on: ['T01'] }),
    ]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('dependency cycle detected')
  })

  it('rejects a blocked task without a reason', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task({ status: 'blocked' })]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('blocked tasks need a blocked_reason')
  })

  it('rejects a passed task without evidence', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task({ status: 'passed' })]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('passed task has no evidence')
  })

  it('accepts a passed task whose evidence is bound to the current HEAD', () => {
    const root = tempRoot()
    initRepo(root)
    const verified = task({ status: 'passed' })
    verified.acceptance[0]!.evidence.push(validEvidence(root))
    writeState(root, state([verified]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(0)
  })

  it('rejects evidence whose declared inputs changed after the recorded SHA', () => {
    const root = tempRoot()
    initRepo(root)
    const source = headSha(root)
    writeFileSync(join(root, 'input.ts'), 'export const value = 2\n')
    commitAll(root, 'change input')
    const verified = task({ status: 'passed' })
    verified.acceptance[0] = acceptance({
      inputs: ['input.ts'],
      evidence: [validEvidence(root, { source_sha: source })],
    })
    writeState(root, state([verified]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('acceptance inputs changed since')
  })

  it('rejects evidence for a command the acceptance item does not declare', () => {
    const root = tempRoot()
    initRepo(root)
    const verified = task({ status: 'passed' })
    verified.acceptance[0]!.evidence.push(validEvidence(root, { command: 'node -e "process.exit(9)"' }))
    writeState(root, state([verified]))
    const result = run(verifyScript, ['--root', root], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('command is not declared by acceptance')
  })
})

describe('delta task selection', () => {
  it('selects the lowest ready leaf task and skips open PRs and parents', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([
      task({ id: 'G2', name: 'second' }),
      task({ id: 'G10', name: 'tenth' }),
      task({ id: 'G11', name: 'open PR', status: 'pr_open', pr: { number: 7, state: 'open' } }),
      task({ id: 'G12', name: 'parent' }),
      task({ id: 'G12.01', name: 'child', parent: 'G12' }),
    ]))
    const result = run(selectScript, ['--root', root, '--json'], root)
    expect(result.status).toBe(0)
    const selected = JSON.parse(result.stdout) as { task_id: string }
    expect(selected.task_id).toBe('G2')
  })

  it('keeps an in-progress task selectable while its PR is open', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([
      task({ id: 'G01', status: 'in_progress', pr: { number: 9, state: 'open' } }),
    ]))
    const result = run(selectScript, ['--root', root, '--json'], root)
    expect(result.status).toBe(0)
    expect((JSON.parse(result.stdout) as { task_id: string }).task_id).toBe('G01')
  })

  it('advances only after dependencies pass', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([
      task({
        id: 'G01',
        status: 'passed',
        acceptance: [acceptance({ evidence: [validEvidence(root)] })],
      }),
      task({ id: 'G02', depends_on: ['G01'] }),
    ]))
    const result = run(selectScript, ['--root', root, '--json'], root)
    expect(result.status).toBe(0)
    expect((JSON.parse(result.stdout) as { task_id: string }).task_id).toBe('G02')
  })
})

describe('delta evidence recording', () => {
  it('records a passing run and derives the passed status from it', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task()]))
    commitAll(root, 'task record')
    const recorded = run(verifyScript, ['--root', root, '--record', 'T01'], root)
    expect(recorded.status).toBe(0)
    expect(recorded.stdout).toContain('T01/T01-A01: passed')
    const afterRecord = readState(root)
    expect(afterRecord.tasks[0]!.acceptance[0]!.evidence).toHaveLength(1)
    expect(afterRecord.tasks[0]!.acceptance[0]!.evidence[0]).toMatchObject({
      source_sha: headSha(root),
      result: 'passed',
      exit_status: 0,
    })
    expect(afterRecord.tasks[0]!.acceptance[0]!.evidence[0]!.artifact_digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(run(verifyScript, ['--root', root, '--record', 'T01'], root).status).toBe(0)
    expect(readState(root).tasks[0]!.acceptance[0]!.evidence).toHaveLength(2)
    expect(run(verifyScript, ['--root', root, '--sync'], root).status).toBe(0)
    expect(readState(root).tasks[0]!.status).toBe('passed')
  })

  it('records a failing run and never lets it satisfy a passed task', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task({
      acceptance: [acceptance({ commands: ['node -e "process.exit(3)"'] })],
    })]))
    commitAll(root, 'task record')
    const recorded = run(verifyScript, ['--root', root, '--record', 'T01'], root)
    expect(recorded.status).toBe(1)
    expect(recorded.stdout).toContain('T01/T01-A01: failed')
    const afterRecord = readState(root)
    expect(afterRecord.tasks[0]!.acceptance[0]!.evidence[0]).toMatchObject({ result: 'failed', exit_status: 3 })
    afterRecord.tasks[0]!.status = 'passed'
    writeState(root, afterRecord)
    const validated = run(verifyScript, ['--root', root], root)
    expect(validated.status).toBe(1)
    expect(validated.stderr).toContain('no valid passing evidence')
  })

  it('downgrades a passed task once its evidence inputs change', () => {
    const root = tempRoot()
    initRepo(root)
    writeState(root, state([task({ acceptance: [acceptance({ inputs: ['input.ts'] })] })]))
    commitAll(root, 'task record')
    expect(run(verifyScript, ['--root', root, '--record', 'T01'], root).status).toBe(0)
    expect(run(verifyScript, ['--root', root, '--sync'], root).status).toBe(0)
    expect(readState(root).tasks[0]!.status).toBe('passed')
    writeFileSync(join(root, 'input.ts'), 'export const value = 3\n')
    commitAll(root, 'change verified input')
    expect(run(verifyScript, ['--root', root, '--sync'], root).status).toBe(0)
    expect(readState(root).tasks[0]!.status).toBe('verification_pending')
  })
})
