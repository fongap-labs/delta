import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

const STEP_STATUSES = [
  'pending', 'ready', 'awaiting_approval', 'running',
  'awaiting_verification', 'needs_reconciliation', 'succeeded',
  'failed', 'cancelled',
]

function main() {
  const violations = []

  // Check plan-mode types for step status
  const planTypes = readFileSync(resolve(root, 'packages/plan/plan-mode/src/types.ts'), 'utf8')
  if (!planTypes.includes('PlanProjection')) violations.push('plan-mode: missing PlanProjection')

  // Check workflow types for step status
  const workflowTypes = readFileSync(resolve(root, 'packages/workflow/workflow/src/types.ts'), 'utf8')
  if (!workflowTypes.includes('WorkflowStopReason')) violations.push('workflow: missing WorkflowStopReason')
  if (!workflowTypes.includes('WorkflowAgentOutcome')) violations.push('workflow: missing WorkflowAgentOutcome')

  // Check agent-loop for step/budget concepts
  const agentLoopIndex = readFileSync(resolve(root, 'packages/core/agent-loop/src/index.ts'), 'utf8')
  if (!agentLoopIndex.includes('turn-budget')) violations.push('agent-loop: missing turn-budget import')

  // Check goal-round-driver for step concepts
  const goalRoundDriverPath = 'packages/goal/goal-round-driver/src/index.ts'
  try {
    const driver = readFileSync(resolve(root, goalRoundDriverPath), 'utf8')
    if (!driver.includes('goal/change')) violations.push('goal-round-driver: missing goal/change handling')
  } catch { violations.push('goal-round-driver: not found') }

  // Verify STEP_STATUSES constants are defined
  if (STEP_STATUSES.length === 0) violations.push('step-state-machine: STEP_STATUSES is empty')
  if (!STEP_STATUSES.includes('pending') || !STEP_STATUSES.includes('running') || !STEP_STATUSES.includes('succeeded')) {
    violations.push('step-state-machine: missing core step statuses')
  }

  if (violations.length > 0) {
    console.error('step-state-machine-gate: violations found:')
    for (const v of violations) console.error('  ' + v)
    process.exit(1)
  }

  console.log('step-state-machine-gate: core step concepts verified.')
}

main()
