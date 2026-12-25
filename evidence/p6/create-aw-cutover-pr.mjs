/**
 * P6 step 5: create the Action Worker central branch-mapping PR via GitHub API.
 * Does not write to the action-worker local workspace (outside project root).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const AW = 'fongap-labs/action-worker'
const AW_LOCAL = 'D:\\900 AIWork\\910 GitHub\\FongHub\\action-worker'
const HEAD_BRANCH = 'refactor/delta-main-cutover'

const api = (method, path, payload) => {
  const args = ['api', '--method', method, `repos/${AW}/${path}`]
  if (payload !== undefined) args.push('--input', '-')
  return JSON.parse(execFileSync('gh', args, { input: payload === undefined ? undefined : JSON.stringify(payload), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
}
const localPolicy = file => readFileSync(`${AW_LOCAL}\\${file}`, 'utf8')

const rulesets = JSON.parse(localPolicy('policies/rulesets.json'))
const delta = rulesets.repositories['fongap-labs/delta']
delta.default_branch = 'main'
delta.governed_branches = {
  main: delta.governed_branches.main,
  'engine/dah': {
    line_id: 'engine/dah',
    release_id: 'delta',
    channels: [],
    merge_queue: false,
    ruleset: { name: 'Protect engine/dah Branch' },
  },
  'engine/dsh': {
    line_id: 'engine/dsh',
    release_id: 'delta',
    channels: [],
    merge_queue: false,
    ruleset: { name: 'Protect engine Branch' },
  },
}
delete rulesets.release_routes['fongap-labs/delta'].custom

const gate = JSON.parse(localPolicy('policies/gate-contract.json'))
delete gate.branch_status_contexts['fongap-labs/delta'].custom

const validation = JSON.parse(localPolicy('policies/dsh-upstream-validation.json'))
validation.target_branch = 'main'

const updates = {
  'policies/rulesets.json': `${JSON.stringify(rulesets, null, 2)}\n`,
  'policies/gate-contract.json': `${JSON.stringify(gate, null, 2)}\n`,
  'policies/dsh-upstream-validation.json': `${JSON.stringify(validation, null, 2)}\n`,
}

const base = api('GET', 'git/ref/heads/main')
const baseSha = base.object.sha
const baseCommit = api('GET', `git/commits/${baseSha}`)
const baseTree = baseCommit.tree.sha

try {
  api('GET', `git/ref/heads/${HEAD_BRANCH}`)
} catch {
  api('POST', 'git/refs', { ref: `refs/heads/${HEAD_BRANCH}`, sha: baseSha })
}

const treeEntries = []
for (const [path, content] of Object.entries(updates)) {
  const blob = api('POST', 'git/blobs', { content: Buffer.from(content, 'utf8').toString('base64'), encoding: 'base64' })
  treeEntries.push({ path, mode: '100644', type: 'blob', sha: blob.sha })
}
const tree = api('POST', 'git/trees', { base_tree: baseTree, tree: treeEntries })
const commit = api('POST', 'git/commits', {
  message: 'chore(governance): align delta branch mapping with main cutover\n\nP6 分支切换后，将 delta 中央策略默认分支与自动升级目标更新为新 main，移除 custom 受管条目，并登记 engine/dah 历史保护与 engine/dsh 上游镜像职责映射；不改其他组织策略，不触发发布。',
  tree: tree.sha,
  parents: [baseSha],
})
api('PATCH', `git/refs/heads/${HEAD_BRANCH}`, { sha: commit.sha, force: false })

const prs = JSON.parse(execFileSync('gh', ['pr', 'list', '--repo', AW, '--state', 'open', '--head', HEAD_BRANCH, '--json', 'number'], { encoding: 'utf8' }))
if (prs.length > 0) {
  console.log(`existing PR #${prs[0].number} for ${HEAD_BRANCH}`)
} else {
  const pr = api('POST', 'pulls', {
    title: 'chore(governance): align delta branch mapping with main cutover',
    head: HEAD_BRANCH,
    base: 'main',
    body: '## Summary\n- Set fongap-labs/delta default_branch to main and remove obsolete custom entries in rulesets.json / gate-contract.json / release_routes.\n- Register engine/dah (protected-history, no release channels) and engine/dsh (upstream-mirror, no release channels) governed branches.\n- Switch dsh-upstream-validation.json target_branch from custom to main.\n\n## Verification\n- Delta remote: main = former custom, engine/dah = former main, engine/dsh unchanged; default branch main; Protect main Branch active; Protect engine/dah Branch active (deletion + non_fast_forward).\n- No changes to other organizations, no release triggered.',
  })
  console.log(`created PR #${pr.number}: ${pr.html_url}`)
}
console.log(`branch ${HEAD_BRANCH} updated at commit ${commit.sha}`)
