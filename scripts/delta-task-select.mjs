/**
 * Deterministic task selection and validation for Delta G+ development.
 * Reads delta-tasks.json and outputs the next executable task.
 */
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)

function loadTasks() {
  const path = join(root, 'delta-tasks.json')
  if (!existsSync(path)) {
    console.error('delta-tasks.json not found')
    process.exit(1)
  }
  return JSON.parse(readFileSync(path, 'utf8'))
}

function findNextTask(state) {
  const { tasks } = state
  // Find tasks with all dependencies passed and status pending or in_progress
  for (const task of tasks) {
    if (task.status === 'passed' || task.status === 'blocked') continue
    const depsPassed = task.depends_on.every(dep => {
      const depTask = tasks.find(t => t.id === dep)
      return depTask?.status === 'passed'
    })
    if (depsPassed) return task
  }
  return null
}

function main() {
  const state = loadTasks()
  if (args.includes('--validate')) {
    console.log('Validating task state...')
    const { tasks } = state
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
        console.error('Dependency cycle detected at task: ' + task.id)
        process.exit(1)
      }
    }
    console.log('Task state schema valid. ' + tasks.length + ' tasks loaded.')
    return
  }
  const next = findNextTask(state)
  if (next) {
    console.log(JSON.stringify({
      task_id: next.id,
      name: next.name,
      status: next.status,
      depends_on: next.depends_on,
      acceptance: next.acceptance
    }, null, 2))
  } else {
    console.log('All tasks completed or blocked.')
  }
}

main()
