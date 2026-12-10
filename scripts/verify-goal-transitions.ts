import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

const GOAL_PHASES = ['active', 'paused', 'blocked', 'complete']

function main() {
  const violations = []

  const typesContent = readFileSync(resolve(root, 'packages/goal/goal/src/types.ts'), 'utf8')
  const foldContent = readFileSync(resolve(root, 'packages/goal/goal/src/fold.ts'), 'utf8')
  const runtimeContent = readFileSync(resolve(root, 'packages/goal/goal/src/runtime.ts'), 'utf8')

  // Check GoalPhase type exists
  if (!typesContent.includes('export type GoalPhase')) violations.push('missing GoalPhase type')

  // Check each phase is defined
  for (const phase of GOAL_PHASES) {
    if (!typesContent.includes('\'' + phase + '\'')) violations.push('missing phase: ' + phase)
  }

  // Check fold.ts validates transitions
  const requiredOperations = ['create', 'edit', 'pause', 'resume', 'complete', 'block']
  for (const op of requiredOperations) {
    if (!foldContent.includes('case \'' + op + '\':')) violations.push('missing fold case: ' + op)
  }

  // Check transition validation rules
  if (!foldContent.includes('goal pause has an invalid phase transition')) violations.push('missing pause transition check')
  if (!foldContent.includes('goal resume has an invalid phase transition')) violations.push('missing resume transition check')
  if (!foldContent.includes('goal complete has an invalid phase transition')) violations.push('missing complete transition check')
  if (!foldContent.includes('goal block has an invalid phase transition')) violations.push('missing block transition check')

  // Check runtime
  if (!runtimeContent.includes('GOAL_CHANGE_VERSION')) violations.push('missing GOAL_CHANGE_VERSION')

  if (violations.length > 0) {
    console.error('goal-state-machine-gate: violations found:')
    for (const v of violations) console.error('  ' + v)
    process.exit(1)
  }

  console.log('goal-state-machine-gate: all invariants verified.')
}

main()
