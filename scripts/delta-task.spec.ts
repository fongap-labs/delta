/** Deterministic task-record rules: P1 priority, dependency relaxation and phase-gated sync. */

import { describe, expect, it } from 'vitest'
import {
  TERMINAL_TASK_STATUSES,
  dependencySatisfied,
  hasValidPassingEvidence,
  isPhasePriorityActive,
  selectNextTask,
  syncTaskStatuses,
  validateDependencyExceptions,
  validateTaskState,
} from './delta-task-lib.mjs'
import type { DevelopmentTask, TaskAcceptance, TaskEvidence, TaskState } from './delta-task-lib.mjs'

const sourceSha = 'a'.repeat(40)
const fingerprint = 'sha256:acceptance-inputs'

const context = {
  headSha: 'b'.repeat(40),
  computeInputFingerprint: () => fingerprint,
  isAncestor: () => true,
  changedFilesSince: () => [],
  readFileAtCommit: () => JSON.stringify({ dependency_exceptions: [] }),
}

function evidence(): TaskEvidence {
  return {
    source_sha: sourceSha,
    command: 'cmd',
    test_entry: 'scripts/example.ts',
    environment: 'win32-x64 node-v26.13.0',
    exit_status: 0,
    result: 'passed',
    recorded_at: '2026-12-19T00:00:00.000Z',
    pr: null,
    input_fingerprint: fingerprint,
  }
}

function acceptance(id = 'X-A01', entries: TaskEvidence[] = [evidence()]): TaskAcceptance {
  return {
    id,
    description: 'acceptance',
    test_entry: 'scripts/example.ts',
    commands: ['cmd'],
    inputs: ['scripts/example.ts'],
    evidence: entries,
  }
}

function task(id: string, overrides: Partial<DevelopmentTask> = {}): DevelopmentTask {
  return {
    id,
    name: id,
    depends_on: [],
    status: 'pending',
    pr: null,
    blocked_reason: null,
    acceptance: [acceptance(`${id}-A01`)],
    ...overrides,
  }
}

function state(tasks: DevelopmentTask[]): TaskState {
  return {
    schema_version: 2,
    repository: 'https://github.com/fongap-labs/delta',
    target_branch: 'custom',
    created_at: '2026-12-19T00:00:00.000Z',
    last_updated: '2026-12-19T00:00:00.000Z',
    tasks,
    dependency_exceptions: [],
  }
}

describe('dependencySatisfied', () => {
  it('accepts any passed dependency', () => {
    expect(dependencySatisfied(task('G1'), { status: 'passed', phase: 'P2' })).toBe(true)
  })

  it('accepts implementation-complete P1 dependencies only for P1 dependents', () => {
    const dependency = { status: 'verification_pending', phase: 'P1' }

    expect(dependencySatisfied(task('G62', { phase: 'P1' }), dependency)).toBe(true)
    expect(dependencySatisfied(task('G1', { phase: 'P2' }), dependency)).toBe(false)
    expect(dependencySatisfied(task('G62', { phase: 'P1' }), { status: 'pending', phase: 'P1' })).toBe(false)
    expect(dependencySatisfied(task('G62', { phase: 'P1' }), { status: 'verification_pending', phase: 'P2' })).toBe(false)
  })
})

describe('hasValidPassingEvidence', () => {
  it('requires valid passing evidence for every declared command', () => {
    const first = evidence()
    const second = { ...evidence(), command: 'cmd-2' }
    const item = { ...acceptance(), commands: ['cmd', 'cmd-2'], evidence: [first, second] }

    expect(hasValidPassingEvidence(item, context)).toBe(true)
    expect(hasValidPassingEvidence({ ...item, evidence: [first] }, context)).toBe(false)
    expect(hasValidPassingEvidence({ ...item, evidence: [first, { ...second, result: 'failed', exit_status: 1 }] }, context)).toBe(false)
  })

  it('lets the latest valid result for each command decide the acceptance item', () => {
    const item = acceptance()
    const failed = { ...evidence(), result: 'failed' as const, exit_status: 1, recorded_at: '2026-12-19T00:00:01.000Z' }
    const passed = { ...evidence(), recorded_at: '2026-12-19T00:00:02.000Z' }

    expect(hasValidPassingEvidence({ ...item, evidence: [evidence(), failed] }, context)).toBe(false)
    expect(hasValidPassingEvidence({ ...item, evidence: [failed, passed] }, context)).toBe(true)
    expect(hasValidPassingEvidence({ ...item, commands: [], evidence: [] }, context)).toBe(false)
  })
})

describe('isPhasePriorityActive', () => {
  it('stays active while a non-gate P1 task is neither passed nor blocked', () => {
    expect(isPhasePriorityActive([task('G61', { phase: 'P1' })])).toBe(true)
    expect(isPhasePriorityActive([task('G61', { phase: 'P1', status: 'verification_pending' })])).toBe(true)
  })

  it('is inactive once P1 tasks are passed or blocked, ignoring the phase gate', () => {
    expect(isPhasePriorityActive([
      task('G61', { phase: 'P1', status: 'passed' }),
      task('G62', { phase: 'P1', status: 'blocked', blocked_reason: 'external environment' }),
      task('G71', { phase: 'P1', phase_gate: true }),
    ])).toBe(false)
  })

  it('treats deferred and not-planned P1 tasks as closed', () => {
    expect(isPhasePriorityActive([
      task('G63', { phase: 'P1', status: 'deferred', blocked_reason: 'later planning' }),
      task('G64', { phase: 'P1', status: 'not_planned', blocked_reason: 'out of scope' }),
    ])).toBe(false)
    expect(TERMINAL_TASK_STATUSES).toEqual(['passed', 'blocked', 'deferred', 'not_planned'])
  })
})

describe('selectNextTask', () => {
  it('forces P1 tasks ahead of earlier-numbered non-P1 tasks', () => {
    const next = selectNextTask(state([task('G1', { phase: 'P2' }), task('G61', { phase: 'P1' })]))

    expect(next?.id).toBe('G61')
  })

  it('skips P1 revision tasks awaiting centralized acceptance until the gate passes', () => {
    const next = selectNextTask(state([
      task('G61', { phase: 'P1', status: 'verification_pending' }),
      task('G62', { phase: 'P1' }),
      task('G71', { phase: 'P1', phase_gate: true, depends_on: ['G61', 'G62'] }),
    ]))

    expect(next?.id).toBe('G62')
  })

  it('selects the phase gate once only revision tasks remain', () => {
    const next = selectNextTask(state([
      task('G61', { phase: 'P1', status: 'verification_pending' }),
      task('G71', { phase: 'P1', phase_gate: true, depends_on: ['G61'] }),
    ]))

    expect(next?.id).toBe('G71')
  })

  it('skips deferred and not-planned tasks', () => {
    const next = selectNextTask(state([
      task('G1', { status: 'deferred', blocked_reason: 'later planning' }),
      task('G2', { status: 'not_planned', blocked_reason: 'out of scope' }),
      task('G3'),
    ]))

    expect(next?.id).toBe('G3')
  })

  it('keeps the existing rules for graphs without P1 tasks', () => {
    const next = selectNextTask(state([
      task('G1', { status: 'passed' }),
      task('G2', { depends_on: ['G1'] }),
      task('G3', { depends_on: ['G2'] }),
    ]))

    expect(next?.id).toBe('G2')
  })
})

describe('validateTaskState', () => {
  it('accepts a phase gate on P1', () => {
    expect(validateTaskState(state([task('G71', { phase: 'P1', phase_gate: true })]))).toEqual([])
  })

  it('rejects unknown phases and duplicate phase gates', () => {
    expect(validateTaskState(state([task('G61', { phase: 'P5' })])))
      .toContain('G61: phase must be one of P1, P2, P3, P4')
    expect(validateTaskState(state([
      task('G61', { phase: 'P1', phase_gate: true }),
      task('G62', { phase: 'P1', phase_gate: true }),
    ]))).toContain('at most one phase_gate task is allowed')
  })

  it('rejects a phase gate outside P1', () => {
    expect(validateTaskState(state([task('G71', { phase: 'P2', phase_gate: true })])))
      .toContain('G71: phase_gate must belong to phase P1')
  })

  it('requires a reason for deferred and not-planned tasks', () => {
    expect(validateTaskState(state([task('G25', { status: 'deferred' })])))
      .toContain('G25: deferred tasks need a blocked_reason')
    expect(validateTaskState(state([task('G26', { status: 'not_planned' })])))
      .toContain('G26: not_planned tasks need a blocked_reason')
    expect(validateTaskState(state([
      task('G25', { status: 'deferred', blocked_reason: 'later planning' }),
      task('G26', { status: 'not_planned', blocked_reason: 'out of scope' }),
    ]))).toEqual([])
  })
})

describe('validateDependencyExceptions', () => {
  const approved = {
    task: 'G08',
    removed_dependency: 'G07',
    reason: 'Recovery is independent of the product entry.',
  }
  const authorization = {
    pull_request: 223,
    url: 'https://github.com/fongap-labs/delta/pull/223',
    merged_at: '2026-12-14T14:51:19Z',
    merge_commit_url: `https://github.com/fongap-labs/delta/commit/${'c'.repeat(40)}`,
  }

  it('accepts an exception only when an ancestor PR commit contains it', () => {
    const record = state([
      task('G07'),
      task('G08', { depends_on: ['G06'] }),
      task('G06'),
    ])
    record.dependency_exceptions = [{ ...approved, authorization }]
    const authorizedContext = {
      ...context,
      isAncestor: (ancestor: string) => ancestor === 'c'.repeat(40),
      readFileAtCommit: () => JSON.stringify({ dependency_exceptions: [approved] }),
    }

    expect(validateDependencyExceptions(record, authorizedContext)).toEqual([])
  })

  it('rejects an exception without a merged PR reference', () => {
    const record = state([task('G07'), task('G08')])
    record.dependency_exceptions = [approved]

    expect(validateDependencyExceptions(record, context).join('\n')).toContain('authorization must identify a merged Delta pull request and commit')
  })

  it('rejects a non-ancestor authorization commit and an exception absent from the PR ledger', () => {
    const record = state([task('G07'), task('G08')])
    record.dependency_exceptions = [{ ...approved, authorization }]
    const nonAncestor = { ...context, isAncestor: () => false }
    const missingFromPr = {
      ...context,
      isAncestor: () => true,
      readFileAtCommit: () => JSON.stringify({ dependency_exceptions: [] }),
    }

    expect(validateDependencyExceptions(record, nonAncestor).join('\n')).toContain('is not an ancestor of HEAD')
    expect(validateDependencyExceptions(record, missingFromPr).join('\n')).toContain('PR #223 did not contain this exception')
  })
})

describe('syncTaskStatuses', () => {
  it('stops P1 revision tasks at verification_pending before the gate passes', () => {
    const record = state([
      task('G61', { phase: 'P1' }),
      task('G71', { phase: 'P1', phase_gate: true, depends_on: ['G61'], acceptance: [acceptance('G71-A01', [])] }),
    ])

    expect(syncTaskStatuses(record, context)).toEqual(['G61: pending -> verification_pending'])
    expect(record.tasks[0]?.status).toBe('verification_pending')
  })

  it('keeps a P1 task pending while one of its acceptance items still has no passing evidence', () => {
    const record = state([
      task('G66', {
        phase: 'P1',
        acceptance: [acceptance('G66-A01'), acceptance('G66-A02', [])],
      }),
      task('G71', { phase: 'P1', phase_gate: true, depends_on: ['G66'], acceptance: [acceptance('G71-A01', [])] }),
    ])

    expect(syncTaskStatuses(record, context)).toEqual([])
    expect(record.tasks[0]?.status).toBe('pending')
  })

  it('releases P1 tasks to passed after the gate passes', () => {
    const record = state([
      task('G61', { phase: 'P1', status: 'verification_pending' }),
      task('G71', { phase: 'P1', phase_gate: true, depends_on: ['G61'] }),
    ])

    expect(syncTaskStatuses(record, context)).toEqual([
      'G71: pending -> passed',
      'G61: verification_pending -> passed',
    ])
    expect(record.tasks.map(entry => entry.status)).toEqual(['passed', 'passed'])
  })

  it('demotes released P1 tasks when the gate is invalidated', () => {
    const record = state([
      task('G61', { phase: 'P1', status: 'passed' }),
      task('G71', { phase: 'P1', phase_gate: true, depends_on: ['G61'], status: 'passed', acceptance: [acceptance('G71-A01', [])] }),
    ])

    expect(syncTaskStatuses(record, context)).toEqual([
      'G71: passed -> verification_pending (evidence, dependencies or phase gate no longer valid)',
      'G61: passed -> verification_pending (evidence, dependencies or phase gate no longer valid)',
    ])
  })

  it('keeps normal promotion for tasks outside P1', () => {
    const record = state([task('G1', { phase: 'P2' })])

    expect(syncTaskStatuses(record, context)).toEqual(['G1: pending -> passed'])
  })

  it('keeps deferred and not-planned tasks closed even with passing evidence', () => {
    const record = state([
      task('G25', { status: 'deferred', blocked_reason: 'later planning' }),
      task('G26', { status: 'not_planned', blocked_reason: 'out of scope' }),
    ])

    expect(syncTaskStatuses(record, context)).toEqual([])
    expect(record.tasks.map(entry => entry.status)).toEqual(['deferred', 'not_planned'])
  })
})
