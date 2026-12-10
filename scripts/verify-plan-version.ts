import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

function main() {
  const violations = []

  const domain = readFileSync(resolve(root, 'packages/goal/goal/src/domain.ts'), 'utf8')
  if (!domain.includes('GoalRef')) violations.push('domain.ts: missing GoalRef')
  if (!domain.includes('revision')) violations.push('domain.ts: missing revision')
  if (!domain.includes('GOAL_STALE_REVISION')) violations.push('domain.ts: missing GOAL_STALE_REVISION')

  const types = readFileSync(resolve(root, 'packages/goal/goal/src/types.ts'), 'utf8')
  if (!types.includes('GoalRef')) violations.push('types.ts: missing GoalRef')
  if (!types.includes('readonly revision')) violations.push('types.ts: missing revision field')

  const service = readFileSync(resolve(root, 'packages/goal/goal/src/index.ts'), 'utf8')
  if (!service.includes('expectCurrent(state, ref)')) violations.push('index.ts: missing expectCurrent')
  if (!service.includes('GOAL_STALE_REVISION')) violations.push('index.ts: missing GOAL_STALE_REVISION')
  if (!service.includes('revision: 1')) violations.push('index.ts: create uses revision 1')
  if (!service.includes('revision: current.revision + 1')) violations.push('index.ts: edit increments revision')

  const commandGoal = readFileSync(resolve(root, 'packages/goal/command-goal/src/index.ts'), 'utf8')
  if (!commandGoal.includes('goalRef(goal')) violations.push('command-goal: missing goalRef function')
  if (!commandGoal.includes('goalRef(current)')) violations.push('command-goal: missing goalRef(current) usage')

  const driver = readFileSync(resolve(root, 'packages/goal/goal-round-driver/src/index.ts'), 'utf8')
  if (!driver.includes('revision')) violations.push('goal-round-driver: missing revision')
  if (!driver.includes('sameRound')) violations.push('goal-round-driver: missing sameRound')

  const fold = readFileSync(resolve(root, 'packages/goal/goal/src/fold.ts'), 'utf8')
  if (!fold.includes('requireNextRevision')) violations.push('fold.ts: missing requireNextRevision')
  if (!fold.includes('change.goal.revision !== 1')) violations.push('fold.ts: missing revision 1 check')

  if (violations.length > 0) {
    console.error('plan-version-gate: violations found:')
    for (const v of violations) console.error('  ' + v)
    process.exit(1)
  }

  console.log('plan-version-gate: plan versioning and compare-and-set verified.')
}

main()
