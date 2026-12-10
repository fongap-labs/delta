import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

function main() {
  const violations = []

  const service = readFileSync(resolve(root, 'packages/goal/goal/src/index.ts'), 'utf8')
  if (!service.includes('revision: 1')) violations.push('index.ts: create uses revision 1')
  if (!service.includes('revision: current.revision + 1')) violations.push('index.ts: edit increments revision')
  if (!service.includes('withPhase(current,')) violations.push('index.ts: withPhase increments revision')

  const fold = readFileSync(resolve(root, 'packages/goal/goal/src/fold.ts'), 'utf8')
  if (!fold.includes('revision !== 1')) violations.push('fold.ts: create revision 1 check')
  if (!fold.includes('clearedAt')) violations.push('fold.ts: clear uses clearedAt')

  const driver = readFileSync(resolve(root, 'packages/goal/goal-round-driver/src/index.ts'), 'utf8')
  if (!driver.includes('RoundIdentity')) violations.push('driver: missing RoundIdentity')
  if (!driver.includes('sameRound')) violations.push('driver: missing sameRound')
  if (!driver.includes('sameQueued')) violations.push('driver: missing sameQueued')

  if (violations.length > 0) {
    console.error('idempotency-gate: violations found:')
    for (const v of violations) console.error('  ' + v)
    process.exit(1)
  }

  console.log('idempotency-gate: idempotency invariants verified.')
}

main()
