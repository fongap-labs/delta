/**
 * Shared deterministic state logic for the Delta development task record.
 * The CLI wrappers own process and git I/O; this module owns pure validation,
 * evidence validity, and task selection so both tools agree on one contract.
 */

/** Every status the development record may carry. */
export const TASK_STATUSES = Object.freeze([
  'pending',
  'ready',
  'in_progress',
  'pr_open',
  'verification_pending',
  'passed',
  'blocked',
  'deferred',
  'not_planned',
])

/** Statuses that are closed to selection and automatic synchronization. */
export const TERMINAL_TASK_STATUSES = Object.freeze([
  'passed',
  'blocked',
  'deferred',
  'not_planned',
])

/** Evidence results recorded by an actual command run. */
export const EVIDENCE_RESULTS = Object.freeze(['passed', 'failed'])

/** Development phases in fixed priority order. */
export const TASK_PHASES = Object.freeze(['P1', 'P2', 'P3', 'P4'])

const FULL_SHA = /^[0-9a-f]{40}$/

/** Whether a value is a plain object rather than an array or null. */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a value is a non-empty trimmed string. */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

/** Whether a value parses as an ISO timestamp. */
function isTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

/**
 * Compare task ids by numeric-aware segments so G2 sorts before G10 and a
 * parent sorts before its dotted children.
 * @param a - first task id
 * @param b - second task id
 * @returns negative, zero, or positive in sort order
 */
export function compareTaskIds(a, b) {
  const left = a.match(/\d+|\D+/g) ?? []
  const right = b.match(/\d+|\D+/g) ?? []
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const one = left[index]
    const other = right[index]
    if (one === undefined) return -1
    if (other === undefined) return 1
    const isOneNumber = /^\d+$/.test(one)
    const isOtherNumber = /^\d+$/.test(other)
    if (isOneNumber && isOtherNumber) {
      const difference = Number(one) - Number(other)
      if (difference !== 0) return difference
    } else if (one !== other) {
      return one < other ? -1 : 1
    }
  }
  return 0
}

/** One repository input matcher: a literal path prefix or a glob. */
function inputMatcher(input) {
  const normalized = input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!normalized.includes('*') && !normalized.includes('?')) {
    return { kind: 'prefix', value: normalized }
  }
  let source = ''
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index]
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        source += '.*'
        index += 1
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return { kind: 'regex', value: new RegExp(`^${source}$`) }
}

/**
 * Whether one repository-relative file is covered by an acceptance input.
 * A literal input matches the path itself or anything below it as a directory.
 * @param file - repository-relative path with forward slashes
 * @param input - declared input path or glob
 * @returns true when the file belongs to the input
 */
export function matchesInput(file, input) {
  const normalized = file.replace(/\\/g, '/')
  const matcher = inputMatcher(input)
  if (matcher.kind === 'prefix') {
    return normalized === matcher.value || normalized.startsWith(`${matcher.value}/`)
  }
  return matcher.value.test(normalized)
}

/**
 * Report why one evidence entry does not prove its acceptance item.
 * @param evidence - recorded evidence entry
 * @param acceptance - owning acceptance item
 * @param context - HEAD sha plus git ancestry and changed-file queries
 * @returns a human-readable problem, or null when the evidence is valid
 */
export function evidenceIssue(evidence, acceptance, context) {
  if (!isRecord(evidence)) return 'evidence must be an object'
  if (typeof evidence.source_sha !== 'string' || !FULL_SHA.test(evidence.source_sha)) {
    return 'source_sha must be a full 40-character lowercase git SHA'
  }
  if (!isNonEmptyString(evidence.command)) return 'command must be a non-empty string'
  if (!acceptance.commands.includes(evidence.command)) {
    return `command is not declared by acceptance ${acceptance.id}: ${evidence.command}`
  }
  if (!EVIDENCE_RESULTS.includes(evidence.result)) return 'result must be passed or failed'
  if (!Number.isInteger(evidence.exit_status)) return 'exit_status must be an integer'
  if (evidence.result === 'passed' && evidence.exit_status !== 0) {
    return 'passing evidence must have exit_status 0'
  }
  if (!isTimestamp(evidence.recorded_at)) return 'recorded_at must be an ISO timestamp'
  // A squash merge rewrites commit SHAs. When the evidence carries an input
  // fingerprint, content identity replaces ancestry as the validity contract.
  if (isNonEmptyString(evidence.input_fingerprint)) {
    if (context.computeInputFingerprint === undefined) {
      return 'input fingerprint requires a fingerprint-capable verification context'
    }
    if (context.computeInputFingerprint(acceptance.inputs) !== evidence.input_fingerprint) {
      return `acceptance inputs changed since ${evidence.source_sha}`
    }
    return null
  }
  if (!context.isAncestor(evidence.source_sha, context.headSha)) {
    return `source ${evidence.source_sha} is not an ancestor of HEAD ${context.headSha}`
  }
  const changed = context.changedFilesSince(evidence.source_sha)
  const touched = changed.filter(file => acceptance.inputs.some(input => matchesInput(file, input)))
  if (touched.length > 0) {
    return `acceptance inputs changed since ${evidence.source_sha}: ${touched.slice(0, 5).join(', ')}`
  }
  return null
}

/**
 * Whether every declared command has a latest valid passing evidence entry.
 * @param acceptance - acceptance item to check
 * @param context - HEAD sha plus git ancestry and changed-file queries
 * @returns true when all commands are proven at HEAD
 */
export function hasValidPassingEvidence(acceptance, context) {
  if (acceptance.commands.length === 0) return false

  const latestByCommand = new Map()
  for (const evidence of acceptance.evidence) {
    if (!acceptance.commands.includes(evidence?.command)
      || evidenceIssue(evidence, acceptance, context) !== null) continue
    const latest = latestByCommand.get(evidence.command)
    if (latest === undefined || Date.parse(evidence.recorded_at) >= Date.parse(latest.recorded_at)) {
      latestByCommand.set(evidence.command, evidence)
    }
  }

  return acceptance.commands.every(command => {
    const latest = latestByCommand.get(command)
    return latest?.result === 'passed' && latest.exit_status === 0
  })
}

/** Validate the optional PR reference shared by tasks and evidence. */
function validatePullRequest(value, field, violations) {
  if (value === null || value === undefined) return
  if (!isRecord(value) || !Number.isInteger(value.number) || !['open', 'merged', 'closed'].includes(value.state)) {
    violations.push(`${field} must be null or {number, state: open|merged|closed}`)
  }
}

/** Validate one evidence entry's shape, independent of git history. */
function validateEvidenceShape(evidence, acceptance, label, violations) {
  if (!isRecord(evidence)) {
    violations.push(`${label}: evidence must be an object`)
    return
  }
  if (typeof evidence.source_sha !== 'string' || !FULL_SHA.test(evidence.source_sha)) {
    violations.push(`${label}: evidence source_sha must be a full 40-character lowercase git SHA`)
  }
  if (!isNonEmptyString(evidence.command)) {
    violations.push(`${label}: evidence command must be a non-empty string`)
  } else if (!acceptance.commands.includes(evidence.command)) {
    violations.push(`${label}: evidence command is not declared by the acceptance item: ${evidence.command}`)
  }
  if (!isNonEmptyString(evidence.test_entry)) {
    violations.push(`${label}: evidence test_entry must be a non-empty string`)
  }
  if (!isNonEmptyString(evidence.environment)) {
    violations.push(`${label}: evidence environment must be a non-empty string`)
  }
  if (!EVIDENCE_RESULTS.includes(evidence.result)) {
    violations.push(`${label}: evidence result must be passed or failed`)
  }
  if (!Number.isInteger(evidence.exit_status)) {
    violations.push(`${label}: evidence exit_status must be an integer`)
  } else if (evidence.result === 'passed' && evidence.exit_status !== 0) {
    violations.push(`${label}: passing evidence must have exit_status 0`)
  }
  if (!isTimestamp(evidence.recorded_at)) {
    violations.push(`${label}: evidence recorded_at must be an ISO timestamp`)
  }
  if (evidence.input_fingerprint !== null && evidence.input_fingerprint !== undefined
    && !isNonEmptyString(evidence.input_fingerprint)) {
    violations.push(`${label}: input_fingerprint must be null or a non-empty string`)
  }
  if (evidence.artifact_digest !== null && evidence.artifact_digest !== undefined
    && !isNonEmptyString(evidence.artifact_digest)) {
    violations.push(`${label}: evidence artifact_digest must be null or a non-empty string`)
  }
  if (evidence.pr !== null && evidence.pr !== undefined && !Number.isInteger(evidence.pr)) {
    violations.push(`${label}: evidence pr must be null or an integer PR number`)
  }
}

/** Validate that every removed dependency was recorded in an ancestor merge. */
export function validateDependencyExceptions(state, context) {
  if (!isRecord(state)) return []
  if (!Array.isArray(state.dependency_exceptions)) return ['dependency_exceptions must be an array']

  const violations = []
  const tasks = Array.isArray(state.tasks) ? state.tasks : []
  for (const [index, exception] of state.dependency_exceptions.entries()) {
    const label = `dependency_exceptions[${index}]`
    if (!isRecord(exception)) {
      violations.push(`${label}: exception must be an object`)
      continue
    }

    const hasTask = isNonEmptyString(exception.task)
    const hasTasks = Array.isArray(exception.tasks)
    if (hasTask === hasTasks) violations.push(`${label}: declare exactly one of task or tasks`)
    const taskIds = hasTask ? [exception.task] : hasTasks ? exception.tasks : []
    if (taskIds.length === 0 || taskIds.some(taskId => !isNonEmptyString(taskId))) {
      violations.push(`${label}: affected tasks must be non-empty task ids`)
    }
    for (const taskId of taskIds) {
      const task = tasks.find(candidate => candidate?.id === taskId)
      if (task === undefined) {
        violations.push(`${label}: unknown affected task ${String(taskId)}`)
        continue
      }
      if (!isNonEmptyString(exception.removed_dependency)) {
        violations.push(`${label}: removed_dependency must be a non-empty task id`)
      } else if (!tasks.some(candidate => candidate?.id === exception.removed_dependency)) {
        violations.push(`${label}: unknown removed dependency ${exception.removed_dependency}`)
      }
      if (Array.isArray(task.depends_on) && task.depends_on.includes(exception.removed_dependency)) {
        violations.push(`${label}: ${taskId} still declares removed dependency ${exception.removed_dependency}`)
      }
      if (exception.replacement_dependencies !== undefined) {
        if (!Array.isArray(exception.replacement_dependencies)
          || exception.replacement_dependencies.some(dependency => !isNonEmptyString(dependency))) {
          violations.push(`${label}: replacement_dependencies must be an array of task ids`)
        } else {
          for (const dependency of exception.replacement_dependencies) {
            if (!Array.isArray(task.depends_on) || !task.depends_on.includes(dependency)) {
              violations.push(`${label}: ${taskId} does not declare replacement dependency ${dependency}`)
            }
          }
        }
      }
    }
    if (!isNonEmptyString(exception.reason)) violations.push(`${label}: reason must be a non-empty string`)

    const authorization = exception.authorization
    const mergeCommitMatch = isRecord(authorization)
      ? /^https:\/\/github\.com\/fongap-labs\/delta\/commit\/([0-9a-f]{40})$/u.exec(authorization.merge_commit_url ?? '')
      : null
    if (!isRecord(authorization)
      || !Number.isInteger(authorization.pull_request)
      || authorization.pull_request < 1
      || authorization.url !== `https://github.com/fongap-labs/delta/pull/${authorization.pull_request}`
      || mergeCommitMatch === null
      || !isTimestamp(authorization.merged_at)) {
      violations.push(`${label}: authorization must identify a merged Delta pull request and commit`)
      continue
    }
    const mergeCommitSha = mergeCommitMatch[1]
    if (context === undefined) continue
    if (!context.isAncestor(mergeCommitSha, context.headSha)) {
      violations.push(`${label}: authorization merge commit ${mergeCommitSha} is not an ancestor of HEAD`)
      continue
    }
    if (context.readFileAtCommit === undefined) {
      violations.push(`${label}: verification context cannot inspect authorization commits`)
      continue
    }
    try {
      const authorizedState = JSON.parse(context.readFileAtCommit(mergeCommitSha, 'delta-tasks.json'))
      const approved = authorizedState.dependency_exceptions?.some(candidate =>
        JSON.stringify(exceptionBasis(candidate)) === JSON.stringify(exceptionBasis(exception)))
      if (!approved) violations.push(`${label}: PR #${authorization.pull_request} did not contain this exception`)
    } catch {
      violations.push(`${label}: cannot read the task ledger from authorization PR #${authorization.pull_request}`)
    }
  }
  return violations
}

/** Stable fields which identify the exception that an authorization approved. */
function exceptionBasis(exception) {
  return {
    task: exception?.task ?? null,
    tasks: exception?.tasks ?? null,
    removed_dependency: exception?.removed_dependency ?? null,
    replacement_dependencies: exception?.replacement_dependencies ?? null,
    reason: exception?.reason ?? null,
  }
}

/**
 * Validate the whole task record.
 * Structural rules always apply; history-bound rules apply when a context is
 * supplied, which the CLI always does inside the repository.
 * @param state - parsed task record
 * @param context - optional HEAD sha plus git ancestry and changed-file queries
 * @returns every violation found, in deterministic task order
 */
export function validateTaskState(state, context) {
  const violations = []
  if (!isRecord(state)) return ['task state must be a JSON object']
  if (state.schema_version !== 2) violations.push('schema_version must be 2')
  if (!isNonEmptyString(state.repository)) violations.push('repository must be a non-empty string')
  if (!isNonEmptyString(state.target_branch)) violations.push('target_branch must be a non-empty string')
  if (!isTimestamp(state.created_at)) violations.push('created_at must be an ISO timestamp')
  if (!isTimestamp(state.last_updated)) violations.push('last_updated must be an ISO timestamp')
  if (!Array.isArray(state.tasks) || state.tasks.length === 0) {
    violations.push('tasks must be a non-empty array')
    return violations
  }

  const ids = new Set()
  for (const task of state.tasks) {
    if (!isRecord(task)) {
      violations.push('every task must be an object')
      continue
    }
    if (!isNonEmptyString(task.id)) {
      violations.push('every task needs a non-empty id')
      continue
    }
    if (ids.has(task.id)) violations.push(`duplicate task id: ${task.id}`)
    ids.add(task.id)
  }
  const byId = new Map(state.tasks.filter(task => isRecord(task) && isNonEmptyString(task.id)).map(task => [task.id, task]))
  violations.push(...validateDependencyExceptions(state, context))

  for (const task of state.tasks) {
    if (!isRecord(task) || !isNonEmptyString(task.id)) continue
    const label = task.id
    if (!isNonEmptyString(task.name)) violations.push(`${label}: name must be a non-empty string`)
    if (!Array.isArray(task.depends_on)) {
      violations.push(`${label}: depends_on must be an array`)
    } else {
      for (const dependency of task.depends_on) {
        if (dependency === label) violations.push(`${label}: depends on itself`)
        else if (!byId.has(dependency)) violations.push(`${label}: depends on unknown task ${dependency}`)
      }
    }
    if (task.parent !== undefined) {
      if (!isNonEmptyString(task.parent) || !byId.has(task.parent)) {
        violations.push(`${label}: parent must reference a known task`)
      } else if (task.parent === label) {
        violations.push(`${label}: parent cannot be itself`)
      }
    }
    if (!TASK_STATUSES.includes(task.status)) {
      violations.push(`${label}: invalid status ${JSON.stringify(task.status)}`)
    }
    if (task.phase !== undefined && !TASK_PHASES.includes(task.phase)) {
      violations.push(`${label}: phase must be one of ${TASK_PHASES.join(', ')}`)
    }
    if (task.phase_gate !== undefined && typeof task.phase_gate !== 'boolean') {
      violations.push(`${label}: phase_gate must be a boolean`)
    }
    validatePullRequest(task.pr, `${label}: pr`, violations)
    if (task.blocked_reason !== null && task.blocked_reason !== undefined
      && !isNonEmptyString(task.blocked_reason)) {
      violations.push(`${label}: blocked_reason must be null or a non-empty string`)
    }
    if (task.status === 'blocked' && !isNonEmptyString(task.blocked_reason)) {
      violations.push(`${label}: blocked tasks need a blocked_reason`)
    }
    if ((task.status === 'deferred' || task.status === 'not_planned')
      && !isNonEmptyString(task.blocked_reason)) {
      violations.push(`${label}: ${task.status} tasks need a blocked_reason`)
    }
    if (!Array.isArray(task.acceptance) || task.acceptance.length === 0) {
      violations.push(`${label}: acceptance must be a non-empty array`)
      continue
    }
    const acceptanceIds = new Set()
    for (const acceptance of task.acceptance) {
      if (!isRecord(acceptance)) {
        violations.push(`${label}: every acceptance item must be an object`)
        continue
      }
      if (!isNonEmptyString(acceptance.id)) {
        violations.push(`${label}: every acceptance item needs a non-empty id`)
        continue
      }
      if (acceptanceIds.has(acceptance.id)) violations.push(`${label}: duplicate acceptance id ${acceptance.id}`)
      acceptanceIds.add(acceptance.id)
      const acceptanceLabel = `${label}/${acceptance.id}`
      if (!isNonEmptyString(acceptance.description)) {
        violations.push(`${acceptanceLabel}: description must be a non-empty string`)
      }
      if (!Array.isArray(acceptance.commands) || acceptance.commands.some(command => !isNonEmptyString(command))) {
        violations.push(`${acceptanceLabel}: commands must be an array of non-empty strings`)
      }
      if (!Array.isArray(acceptance.inputs) || acceptance.inputs.some(input => !isNonEmptyString(input))) {
        violations.push(`${acceptanceLabel}: inputs must be an array of non-empty strings`)
      }
      if (acceptance.commands?.length > 0 && !isNonEmptyString(acceptance.test_entry)) {
        violations.push(`${acceptanceLabel}: test_entry is required when commands are declared`)
      }
      if (!Array.isArray(acceptance.evidence)) {
        violations.push(`${acceptanceLabel}: evidence must be an array`)
        continue
      }
      for (const evidence of acceptance.evidence) {
        validateEvidenceShape(evidence, acceptance, acceptanceLabel, violations)
      }
    }
  }

  const phaseGates = [...byId.values()].filter(task => task.phase_gate === true)
  if (phaseGates.length > 1) violations.push('at most one phase_gate task is allowed')
  for (const gate of phaseGates) {
    if (gate.phase !== 'P1') violations.push(`${gate.id}: phase_gate must belong to phase P1`)
  }

  for (const task of byId.values()) {
    const visited = new Set()
    let current = task
    while (current?.parent !== undefined) {
      if (visited.has(current.id)) {
        violations.push(`${task.id}: parent chain contains a cycle`)
        break
      }
      visited.add(current.id)
      current = byId.get(current.parent)
    }
  }

  const visited = new Set()
  const visiting = new Set()
  function visit(taskId) {
    if (visiting.has(taskId)) return true
    if (visited.has(taskId)) return false
    visiting.add(taskId)
    const task = byId.get(taskId)
    for (const dependency of task?.depends_on ?? []) {
      if (visit(dependency)) return true
    }
    visiting.delete(taskId)
    visited.add(taskId)
    return false
  }
  for (const id of byId.keys()) {
    if (visit(id)) {
      violations.push(`dependency cycle detected at task ${id}`)
      break
    }
  }

  const isPassed = id => byId.get(id)?.status === 'passed'
  for (const task of byId.values()) {
    if (task.status === 'ready' || task.status === 'pr_open') {
      for (const dependency of task.depends_on) {
        if (!isPassed(dependency)) {
          violations.push(`${task.id}: status ${task.status} requires dependency ${dependency} to be passed`)
        }
      }
    }
    if (task.status === 'passed') {
      for (const dependency of task.depends_on) {
        if (!acceptanceDependencySatisfied(task, byId.get(dependency))) {
          violations.push(`${task.id}: status ${task.status} requires dependency ${dependency} to be passed`)
        }
      }
    }
    if (task.status !== 'passed') continue
    const children = [...byId.values()].filter(candidate => candidate.parent === task.id)
    for (const child of children) {
      if (child.status !== 'passed') {
        violations.push(`${task.id}: cannot be passed while child ${child.id} is ${child.status}`)
      }
    }
    for (const acceptance of task.acceptance) {
      if (acceptance.evidence.length === 0) {
        violations.push(`${task.id}/${acceptance.id}: passed task has no evidence`)
        continue
      }
      if (context === undefined) continue
      if (!hasValidPassingEvidence(acceptance, context)) {
        const issues = acceptance.evidence
          .map(evidence => evidenceIssue(evidence, acceptance, context))
          .filter(issue => issue !== null)
        violations.push(`${task.id}/${acceptance.id}: no valid passing evidence${issues.length > 0 ? ` (${issues[0]})` : ''}`)
      }
    }
  }

  return violations
}

/**
 * Whether a task may proceed past one dependency.
 * During P1 revision, a P1 dependency whose implementation is complete but
 * whose centralized acceptance is pending still satisfies selection.
 * @param task - dependent task
 * @param dependency - declared dependency
 * @returns true when the dependency does not block the dependent
 */
export function dependencySatisfied(task, dependency) {
  if (dependency?.status === 'passed') return true
  return task.phase === 'P1' && dependency?.phase === 'P1' && dependency?.status === 'verification_pending'
}

/**
 * Whether a task may record a passed status over one dependency.
 * Only the phase gate may pass while its P1 dependencies await centralized
 * acceptance; every other task needs a passed dependency.
 * @param task - dependent task
 * @param dependency - declared dependency
 * @returns true when the dependency does not block a passed status
 */
export function acceptanceDependencySatisfied(task, dependency) {
  if (dependency?.status === 'passed') return true
  return task.phase_gate === true && dependency?.phase === 'P1' && dependency?.status === 'verification_pending'
}

/**
 * Whether any P1 revision task is still active, which forces P1-only selection.
 * @param tasks - every task in the development record
 * @returns true while a non-gate P1 task is neither terminal nor closed
 */
export function isPhasePriorityActive(tasks) {
  return tasks.some(task => task.phase === 'P1' && task.phase_gate !== true
    && !TERMINAL_TASK_STATUSES.includes(task.status))
}

/**
 * Select the next executable task in fixed id order.
 * Passed, blocked, deferred, not-planned, fully PR-carried, parent tasks and
 * (before the phase gate passes) P1 tasks awaiting centralized acceptance are
 * skipped. While any P1 task is active, only P1 tasks are eligible.
 * Dependencies must be passed, or for P1 tasks implementation-complete P1
 * dependencies.
 * @param state - parsed task record
 * @returns the next task, or null when nothing is executable
 */
export function selectNextTask(state) {
  const tasks = [...state.tasks].sort((one, other) => compareTaskIds(one.id, other.id))
  const byId = new Map(tasks.map(task => [task.id, task]))
  const phaseGate = tasks.find(task => task.phase_gate === true)
  const phaseGatePassed = phaseGate === undefined || phaseGate.status === 'passed'
  const p1Active = isPhasePriorityActive(tasks)
  return tasks.find(task =>
    !(p1Active && task.phase !== 'P1')
    && !TERMINAL_TASK_STATUSES.includes(task.status)
    && !(task.pr?.state === 'open' && task.status === 'pr_open')
    && !(task.phase === 'P1' && task.phase_gate !== true && !phaseGatePassed && task.status === 'verification_pending')
    && !tasks.some(candidate => candidate.parent === task.id)
    && task.depends_on.every(dependency => dependencySatisfied(task, byId.get(dependency)))) ?? null
}

/**
 * Derive status transitions from real evidence.
 * P1 revision tasks stop at verification_pending until the phase gate passes;
 * the gate itself follows normal rules so centralized acceptance can release them.
 * @param state - parsed task record, mutated in place
 * @param context - HEAD sha plus git ancestry and changed-file queries
 * @returns human-readable transitions
 */
export function syncTaskStatuses(state, context) {
  const changes = []
  const byId = new Map(state.tasks.map(task => [task.id, task]))
  const phaseGate = state.tasks.find(task => task.phase_gate === true)
  const isPhaseGatePassed = () => phaseGate === undefined || phaseGate.status === 'passed'
  let hasChanged = true
  while (hasChanged) {
    hasChanged = false
    for (const task of [...state.tasks].sort((one, other) => one.id.localeCompare(other.id))) {
      const dependenciesSatisfied = task.depends_on.every(dependency => dependencySatisfied(task, byId.get(dependency)))
      const acceptanceDependenciesPassed = task.depends_on.every(dependency => acceptanceDependencySatisfied(task, byId.get(dependency)))
      const childrenPassed = state.tasks
        .filter(candidate => candidate.parent === task.id)
        .every(child => child.status === 'passed')
      const evidenceComplete = task.acceptance.length > 0
        && task.acceptance.every(acceptance => hasValidPassingEvidence(acceptance, context))
      const isPhaseBlocked = task.phase === 'P1' && task.phase_gate !== true && !isPhaseGatePassed()
      if (task.status === 'passed' && (isPhaseBlocked || !acceptanceDependenciesPassed || !evidenceComplete || !childrenPassed)) {
        task.status = 'verification_pending'
        changes.push(`${task.id}: passed -> verification_pending (evidence, dependencies or phase gate no longer valid)`)
        hasChanged = true
      } else if (TERMINAL_TASK_STATUSES.includes(task.status)) {
        continue
      } else if (acceptanceDependenciesPassed && childrenPassed && evidenceComplete) {
        const target = isPhaseBlocked ? 'verification_pending' : 'passed'
        if (task.status !== target) {
          changes.push(`${task.id}: ${task.status} -> ${target}`)
          task.status = target
          hasChanged = true
        }
      } else if (isPhaseBlocked && dependenciesSatisfied && childrenPassed
        && task.status !== 'verification_pending'
        && evidenceComplete) {
        changes.push(`${task.id}: ${task.status} -> verification_pending`)
        task.status = 'verification_pending'
        hasChanged = true
      }
    }
  }
  return changes
}
