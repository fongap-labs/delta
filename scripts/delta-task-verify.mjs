/**
 * Delta task state verification gate.
 * Validates delta-tasks.json schema and dependency graph integrity.
 */
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

function requireFile(path, label) {
  const fullPath = join(root, path)
  if (!existsSync(fullPath)) throw new Error('delta-task-verify: missing ' + label)
  return fullPath
}

function main() {
  const path = requireFile('delta-tasks.json', 'delta-tasks.json')
  const state = JSON.parse(readFileSync(path, 'utf8'))

  if (state.schema_version !== 1) {
    console.error('delta-task-verify: unsupported schema_version: ' + state.schema_version)
    process.exit(1)
  }

  const { tasks } = state
  if (!Array.isArray(tasks)) {
    console.error('delta-task-verify: tasks must be an array')
    process.exit(1)
  }

  // Validate task structure
  const ids = new Set()
  for (const task of tasks) {
    if (typeof task.id !== 'string' || !task.id) {
      console.error('delta-task-verify: task missing id')
      process.exit(1)
    }
    if (ids.has(task.id)) {
      console.error('delta-task-verify: duplicate task id: ' + task.id)
      process.exit(1)
    }
    ids.add(task.id)
    if (!Array.isArray(task.depends_on)) {
      console.error('delta-task-verify: task ' + task.id + ' depends_on must be an array')
      process.exit(1)
    }
    for (const dep of task.depends_on) {
      if (!ids.has(dep)) {
        // Forward reference is allowed if it will be defined later
        const exists = tasks.some(t => t.id === dep)
        if (!exists) {
          console.error('delta-task-verify: task ' + task.id + ' depends on unknown task: ' + dep)
          process.exit(1)
        }
      }
    }
    const validStatuses = ['pending', 'in_progress', 'pr_open', 'verification_pending', 'passed', 'blocked']
    if (!validStatuses.includes(task.status)) {
      console.error('delta-task-verify: task ' + task.id + ' invalid status: ' + task.status)
      process.exit(1)
    }
  }

  // Check for dependency cycles
  const visited = new Set()
  const visiting = new Set()
  function hasCycle(taskId) {
    if (visiting.has(taskId)) return true
    if (visited.has(taskId)) return false
    visiting.add(taskId)
    const task = tasks.find(t => t.id === taskId)
    if (!task) { visiting.delete(taskId); return false }
    for (const dep of task.depends_on) {
      if (hasCycle(dep)) return true
    }
    visiting.delete(taskId)
    visited.add(taskId)
    return false
  }
  for (const task of tasks) {
    if (hasCycle(task.id)) {
      console.error('delta-task-verify: dependency cycle detected at task: ' + task.id)
      process.exit(1)
    }
  }

  console.log('delta-task-verify: schema valid, no dependency cycles. ' + tasks.length + ' tasks verified.')
}

main()
