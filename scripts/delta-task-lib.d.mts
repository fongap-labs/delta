/**
 * Type contract for the deterministic Delta development-task record.
 * The implementation stays in delta-task-lib.mjs; this declaration gives
 * TypeScript consumers and specs real types without duplicating logic.
 */

/** Every status the development record may carry. */
export const TASK_STATUSES: readonly string[]

/** Statuses that are closed to selection and automatic synchronization. */
export const TERMINAL_TASK_STATUSES: readonly string[]

/** Evidence results recorded by an actual command run. */
export const EVIDENCE_RESULTS: readonly string[]

/** Development phases in fixed priority order. */
export const TASK_PHASES: readonly string[]

/** HEAD sha plus the git queries evidence validity needs. */
export interface TaskContext {
  headSha: string
  computeInputFingerprint?: (inputs: readonly string[]) => string
  isAncestor: (ancestor: string, descendant: string) => boolean
  changedFilesSince: (sha: string) => string[]
  readFileAtCommit?: (sha: string, path: string) => string
}

/** One dependency removal justified by an already merged task-graph change. */
export interface TaskDependencyException {
  task?: string
  tasks?: string[]
  removed_dependency?: string
  replacement_dependencies?: string[]
  reason?: string
  authorization?: {
    pull_request?: number
    url?: string
    merged_at?: string
    merge_commit_url?: string
  }
}

/** One real command result recorded against an acceptance item. */
export interface TaskEvidence {
  source_sha?: unknown
  command?: unknown
  test_entry?: unknown
  environment?: unknown
  exit_status?: unknown
  result?: unknown
  artifact_digest?: unknown
  input_fingerprint?: unknown
  recorded_at?: unknown
  pr?: unknown
}

/** One acceptance item of a development task. */
export interface TaskAcceptance {
  id: string
  description?: string
  test_entry?: string
  commands: string[]
  inputs: string[]
  evidence: TaskEvidence[]
}

/** The status and phase facts shared by tasks and their dependencies. */
export interface TaskPhaseState {
  status: string
  phase?: string
  phase_gate?: boolean
}

/** One development task in the single G-series record. */
export interface DevelopmentTask extends TaskPhaseState {
  id: string
  name?: string
  depends_on: string[]
  pr?: { number: number; state: string } | null
  blocked_reason?: string | null
  parent?: string
  acceptance: TaskAcceptance[]
}

/** Parsed delta-tasks.json document. */
export interface TaskState {
  schema_version?: number
  repository?: string
  target_branch?: string
  created_at?: string
  last_updated?: string
  tasks: DevelopmentTask[]
  dependency_exceptions: TaskDependencyException[]
}

/**
 * Compare task ids by numeric-aware segments.
 * @param a - first task id
 * @param b - second task id
 * @returns negative, zero, or positive in sort order
 */
export function compareTaskIds(a: string, b: string): number

/**
 * Whether one repository-relative file is covered by an acceptance input.
 * @param file - repository-relative path with forward slashes
 * @param input - declared input path or glob
 * @returns true when the file belongs to the input
 */
export function matchesInput(file: string, input: string): boolean

/**
 * Report why one evidence entry does not prove its acceptance item.
 * @param evidence - recorded evidence entry
 * @param acceptance - owning acceptance item
 * @param context - HEAD sha plus git ancestry and changed-file queries
 * @returns a human-readable problem, or null when the evidence is valid
 */
export function evidenceIssue(evidence: TaskEvidence, acceptance: TaskAcceptance, context: TaskContext): string | null

/**
 * Whether every declared command has a latest valid passing evidence entry.
 * @param acceptance - acceptance item to check
 * @param context - HEAD sha plus git ancestry and changed-file queries
 * @returns true when all commands are proven at HEAD
 */
export function hasValidPassingEvidence(acceptance: TaskAcceptance, context: TaskContext): boolean

/** Validate dependency-removal records against their merged PR commit. */
export function validateDependencyExceptions(state: unknown, context?: TaskContext): string[]

/**
 * Validate the whole task record.
 * @param state - parsed task record
 * @param context - optional HEAD sha plus git ancestry and changed-file queries
 * @returns every violation found, in deterministic task order
 */
export function validateTaskState(state: unknown, context?: TaskContext): string[]

/**
 * Whether a task may proceed past one dependency.
 * @param task - dependent task
 * @param dependency - declared dependency
 * @returns true when the dependency does not block the dependent
 */
export function dependencySatisfied(task: TaskPhaseState, dependency: TaskPhaseState | undefined): boolean

/**
 * Whether a task may record a passed status over one dependency.
 * @param task - dependent task
 * @param dependency - declared dependency
 * @returns true when the dependency does not block a passed status
 */
export function acceptanceDependencySatisfied(task: TaskPhaseState, dependency: TaskPhaseState | undefined): boolean

/**
 * Whether any P1 revision task is still active, which forces P1-only selection.
 * @param tasks - every task in the development record
 * @returns true while a non-gate P1 task is neither passed nor blocked
 */
export function isPhasePriorityActive(tasks: readonly TaskPhaseState[]): boolean

/**
 * Select the next executable task in fixed id order.
 * @param state - parsed task record
 * @returns the next task, or null when nothing is executable
 */
export function selectNextTask(state: TaskState): DevelopmentTask | null

/**
 * Derive status transitions from real evidence.
 * @param state - parsed task record, mutated in place
 * @param context - HEAD sha plus git ancestry and changed-file queries
 * @returns human-readable transitions
 */
export function syncTaskStatuses(state: TaskState, context: TaskContext): string[]
