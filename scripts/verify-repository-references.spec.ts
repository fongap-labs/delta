import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, type TestContext } from 'vitest'
import { findRepositoryReferences, repositoryCommits, scanRepositoryReferences, uniquePrefixMatch } from './verify-repository-references.ts'

const organizationUrl = `https://${['github.com', ['deepseek', 'harness'].join('-')].join('/')}`

function repository(test: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-repository-references-'))
  test.onTestFinished(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  function git(args: string[], input?: string): string {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, 'global.gitconfig'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Repository reference test',
        GIT_AUTHOR_EMAIL: 'repository-reference@example.invalid',
        GIT_COMMITTER_NAME: 'Repository reference test',
        GIT_COMMITTER_EMAIL: 'repository-reference@example.invalid',
      },
      ...(input === undefined ? {} : { input }),
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim()
  }
  function write(file: string, source: string): void {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
  }
  git(['init', '--quiet'])
  write('tracked.md', 'release tags\n')
  git(['add', 'tracked.md'])
  const tree = git(['write-tree'])
  const commit = git(['commit-tree', tree, '-m', 'fixture'])
  git(['update-ref', 'HEAD', commit])
  return { root, git, write, commit, tree }
}

/** Two commit object bodies whose object names share at least `length` leading hexadecimal digits. */
function collidingCommitBodies(tree: string, length: number): [string, string] {
  const algorithm = tree.length === 64 ? 'sha256' : 'sha1'
  const seen = new Map<string, string>()
  for (let index = 0; ; index += 1) {
    const body = `tree ${tree}\nauthor T <t@example.invalid> 0 +0000\ncommitter T <t@example.invalid> 0 +0000\n\ncollision ${String(index)}\n`
    const prefix = createHash(algorithm).update(`commit ${String(Buffer.byteLength(body))}\0${body}`).digest('hex').slice(0, length)
    if (!/[a-f]/.test(prefix)) continue
    const previous = seen.get(prefix)
    if (previous !== undefined) return [previous, body]
    seen.set(prefix, body)
  }
}

describe('unique object-name prefix search', () => {
  it.each([
    [['aaa1', 'bbb2', 'ccc3'], 'bbb', 'bbb2'],
    [['abc1', 'abc2'], 'abc', undefined],
    [['a1', 'b2'], 'b', 'b2'],
    [['abc', 'abd'], 'abc', 'abc'],
    [['abc'], 'abd', undefined],
    [['abc'], 'abcd', undefined],
    [[], 'abc', undefined],
  ] as const)('finds in %j the one name starting with %s', (objects, prefix, expected) => {
    expect(uniquePrefixMatch(objects, prefix)).toBe(expected)
  })
})

describe('maintained repository reference policy', () => {
  const numericCommit = String(6_344_383)

  it.each([
    ['uv.lock', `artifact = { size = ${numericCommit} }`],
    ['pyproject.toml', `sdist.size = ${numericCommit}`],
    ['fixture.json', `{"context_length": ${numericCommit}}`],
    ['package.json', `{"version": "1.0.${numericCommit}"}`],
    ['config.toml', `rev = "${numericCommit}"`],
    ['notes.md', `commit ${numericCommit}\nhttps://example.invalid/commit/${numericCommit}`],
    ['source.ts', `// commit ${numericCommit}`],
  ])('accepts decimal-only tokens in %s even when they name a commit', (file, source) => {
    expect(findRepositoryReferences(file, source, new Set([numericCommit]))).toEqual([])
  })

  it.each([7, 12, 40])('accepts a decimal-only %i-character token beside a hexadecimal commit', (length) => {
    const decimal = '1'.repeat(length)
    const hexadecimal = `${'1'.repeat(length - 1)}a`
    expect(findRepositoryReferences('source.md', `${decimal} ${hexadecimal}`, new Set([decimal, hexadecimal]))).toEqual([
      { file: 'source.md', line: 1, kind: 'commit-hash' },
    ])
    expect(findRepositoryReferences('source.md', decimal, new Set([decimal]))).toEqual([])
  })

  it.each([
    ['pyproject.toml', 'size = "HASH"', 1],
    ['fixture.json', '{"revision": "HASH"}', 1],
    ['notes.md', 'release\ncommit HASH', 2],
    ['source.ts', '// commit HASH', 1],
  ] as const)('rejects commit tokens containing a hex letter in %s', (file, template, line) => {
    const hash = `${numericCommit}a`
    expect(findRepositoryReferences(file, template.replace('HASH', hash), new Set([hash]))).toEqual([
      { file, line, kind: 'commit-hash' },
    ])
  })

  it('permits exact machine-readable source pins and rejects other commit references in the same files', () => {
    const hash = `${'1'.repeat(39)}a`
    const commits = new Set([hash])
    expect(findRepositoryReferences('delta-tasks.json', `        "source_sha": "${hash}",`, commits)).toEqual([])
    expect(findRepositoryReferences('delta-baseline.json', `  "baseline_sha": "${hash}",`, commits)).toEqual([])
    expect(findRepositoryReferences('upstream.lock.json', `  "commit": "${hash}",`, commits)).toEqual([])
    expect(findRepositoryReferences('packages/client/ui-theme/generated/design-audit.json', `    "revision": "${hash}",`, commits)).toEqual([])
    expect(findRepositoryReferences('delta-tasks.json', `  "note": "${hash}",`, commits)).toEqual([
      { file: 'delta-tasks.json', line: 1, kind: 'commit-hash' },
    ])
  })

  it('accepts inline commit identifiers in the active changelog history', () => {
    const hash = '6344383a'
    const source = [
      '## [Unreleased]',
      `- historical entry \`${hash}\``,
      `- bare reference ${hash}`,
      '## [1.0.0]',
      `- released reference ${hash}`,
    ].join('\n')
    expect(findRepositoryReferences('CHANGELOG.md', source, new Set([hash]))).toEqual([
      { file: 'CHANGELOG.md', line: 3, kind: 'commit-hash' },
    ])
  })
  it('accepts byte counts in package metadata and rejects references on added lines', () => {
    const file = 'pyproject.toml'
    const source = '[package]\nsdist = { size = 6344383 }'
    const sizes = new Set([...source.matchAll(/\bsize\s*=\s*(\d+)/g)].map(match => match[1] ?? ''))
    expect(sizes.size).toBeGreaterThan(0)
    expect(sizes).not.toContain('')
    expect(findRepositoryReferences(file, source, sizes)).toEqual([])
    const hash = `${numericCommit}a`
    expect(findRepositoryReferences(file, `${source}\n# commit ${hash}\n# ${organizationUrl}`, new Set([...sizes, hash]))).toEqual([
      { file, line: source.split('\n').length + 1, kind: 'commit-hash' },
      { file, line: source.split('\n').length + 2, kind: 'organization-url' },
    ])
  })

  it('excludes a real numeric commit prefix from both candidate resolution and file findings', (test) => {
    const fixture = repository(test)
    const algorithm = fixture.tree.length === 64 ? 'sha256' : 'sha1'
    for (let index = 0; ; index += 1) {
      const body = `tree ${fixture.tree}\nauthor T <t@example.invalid> 0 +0000\ncommitter T <t@example.invalid> 0 +0000\n\nnumeric ${String(index)}\n`
      const commit = createHash(algorithm).update(`commit ${String(Buffer.byteLength(body))}\0${body}`).digest('hex')
      if (!/^\d{7}/.test(commit) || !/[a-f]/.test(commit.slice(0, 40))) continue
      fixture.git(['hash-object', '-t', 'commit', '-w', '--stdin'], body)
      const decimal = commit.slice(0, 7)
      const hexadecimal = commit.slice(0, Math.max(8, commit.search(/[a-f]/) + 1))
      const source = `commit ${decimal}\ncommit ${hexadecimal}`
      expect(repositoryCommits(fixture.root, [source])).toEqual(new Set([hexadecimal]))
      fixture.write('references.md', source)
      expect(scanRepositoryReferences(fixture.root)).toEqual([
        { file: 'references.md', line: 2, kind: 'commit-hash' },
      ])
      return
    }
  })

  it('permits only the independent kit repository and its source URLs', () => {
    for (const suffix of ['', '.git', '/tree/main/packages/entry']) {
      expect(findRepositoryReferences('package.json', `${organizationUrl}/libreoffice-kit${suffix}`, new Set())).toEqual([])
    }
    for (const suffix of ['-other', '.example', 's']) {
      expect(findRepositoryReferences('package.json', `${organizationUrl}/libreoffice-kit${suffix}`, new Set())).toHaveLength(1)
    }
  })

  it('rejects complete and abbreviated commit identifiers in tracked, staged, and new files', (test) => {
    const fixture = repository(test)
    fixture.write('tracked.md', `release\n${fixture.commit}\n${fixture.commit.toUpperCase()}\n`)
    const firstLetterEnd = fixture.commit.search(/[a-f]/) + 1
    fixture.write('staged.md', fixture.commit.slice(0, Math.max(7, firstLetterEnd)))
    fixture.git(['add', 'staged.md'])
    fixture.write('new.md', `\0${fixture.commit.slice(0, Math.max(12, firstLetterEnd))}`)

    expect(scanRepositoryReferences(fixture.root)).toEqual(expect.arrayContaining([
      { file: 'tracked.md', line: 2, kind: 'commit-hash' },
      { file: 'tracked.md', line: 3, kind: 'commit-hash' },
      { file: 'staged.md', line: 1, kind: 'commit-hash' },
      { file: 'new.md', line: 1, kind: 'commit-hash' },
    ]))
    expect(scanRepositoryReferences(fixture.root)).toHaveLength(4)
  })

  it('checks available unreachable commits without requiring a branch or network', (test) => {
    const fixture = repository(test)
    const unreachable = fixture.git(['commit-tree', fixture.tree, '-m', 'unreachable fixture'])
    fixture.write('unreachable.md', unreachable)
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'unreachable.md', line: 1, kind: 'commit-hash' },
    ])
  })

  it('does not fetch missing commits from a partial clone\'s promisor remote', (test) => {
    const remote = repository(test)
    remote.git(['config', 'uploadpack.allowFilter', 'true'])
    const clone = join(remote.root, 'partial-clone')
    remote.git(['clone', '--filter=blob:none', '--no-local', remote.root, clone])
    const missing = remote.git(['commit-tree', remote.tree, '-p', remote.commit, '-m', 'remote-only fixture'])
    remote.git(['update-ref', 'HEAD', missing])
    remote.write('partial-clone/new.md', missing)

    expect(scanRepositoryReferences(clone)).toEqual([])
    expect(execFileSync('git', ['cat-file', '--batch-check'], {
      cwd: clone,
      encoding: 'utf8',
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
      input: `${missing}\n`,
    }).trim()).toBe(`${missing} missing`)
  })

  it('accepts blobs, trees, unknown hex, long digests, and identifiers embedded in alphanumeric words', (test) => {
    const fixture = repository(test)
    const blob = fixture.git(['hash-object', '-w', '--stdin'], 'blob fixture')
    fixture.write('accepted.md', [
      blob,
      fixture.tree,
      '0'.repeat(40),
      `${fixture.commit}${'0'.repeat(24)}`,
      fixture.commit.slice(0, 6),
      `prefix${fixture.commit}`,
      `${fixture.commit}suffix`,
      'dsh-v0.0.1-rc.1',
    ].join('\n'))
    expect(scanRepositoryReferences(fixture.root)).toEqual([])
  })

  it('accepts a prefix that two available commits share and rejects a longer unique prefix', (test) => {
    const fixture = repository(test)
    const [first, second] = collidingCommitBodies(fixture.tree, 7).map(body =>
      fixture.git(['hash-object', '-t', 'commit', '-w', '--stdin'], body))
    if (first === undefined || second === undefined) throw new Error('fixture must write two commits')
    let shared = 0
    while (first[shared] === second[shared]) shared += 1
    expect(shared).toBeGreaterThanOrEqual(7)
    fixture.write('ambiguous.md', first.slice(0, 7))
    fixture.write('unique.md', first.slice(0, shared + 1))
    expect(scanRepositoryReferences(fixture.root)).toEqual([{ file: 'unique.md', line: 1, kind: 'commit-hash' }])
  })

  it('accepts hexadecimal branch names that do not match the referenced commit identifier', (test) => {
    const fixture = repository(test)
    const branch = 'b'.repeat(12)
    fixture.git(['update-ref', `refs/heads/${branch}`, fixture.commit])
    fixture.write('branch.md', branch)
    expect(scanRepositoryReferences(fixture.root)).toEqual([])
  })

  it('excludes only ignored new files, vendored sources, and deleted files', (test) => {
    const fixture = repository(test)
    fixture.write('.gitignore', 'ignored.md\ntracked-ignore.md\n')
    fixture.write('ignored.md', fixture.commit)
    fixture.write('vendor/project/file.md', `${fixture.commit}\n${organizationUrl}`)
    fixture.write('tracked-ignore.md', fixture.commit)
    fixture.git(['add', '--force', 'tracked-ignore.md'])
    unlinkSync(join(fixture.root, 'tracked.md'))

    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'tracked-ignore.md', line: 1, kind: 'commit-hash' },
    ])
  })

  it.skipIf(process.platform === 'win32')('inspects dangling symlink targets without following files outside the tree', (test) => {
    const fixture = repository(test)
    symlinkSync(`../${fixture.commit}`, join(fixture.root, 'reference-link'))
    symlinkSync('../outside', join(fixture.root, 'ordinary-link'))
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'reference-link', line: 1, kind: 'commit-hash' },
    ])
  })

  it('rejects literal, encoded, escaped, case-varied, and compatibility forms of the organization URL', () => {
    const fullwidth = organizationUrl.split('').map(character =>
      String.fromCodePoint(character.charCodeAt(0) + 0xfee0)).join('')
    const source = [
      organizationUrl,
      `${organizationUrl.toUpperCase()}/project`,
      organizationUrl.replaceAll('/', '\\/'),
      organizationUrl.replaceAll('/', String.raw`\u002f`),
      organizationUrl.replaceAll('/', String.raw`\x2f`),
      organizationUrl.replaceAll('/', '%2F').replace('github', '%67ithub'),
      organizationUrl.replaceAll('/', '&#47;'),
      organizationUrl.replaceAll('/', '&#x2f;'),
      organizationUrl.replaceAll('/', '&sol;').replaceAll('-', '&hyphen;'),
      fullwidth,
      `${organizationUrl}?tab=repositories`,
    ].join('\n')
    expect(findRepositoryReferences('source.md', source, new Set())).toEqual(
      source.split('\n').map((_line, index) => ({ file: 'source.md', line: index + 1, kind: 'organization-url' })),
    )
  })

  it('accepts distinct organization names and excludes vendored paths', () => {
    expect(findRepositoryReferences('source.md', `${organizationUrl}-tools/project`, new Set())).toEqual([])
    expect(findRepositoryReferences('vendor/project/source.md', organizationUrl, new Set())).toEqual([])
  })
})

describe('delta task state', () => {
  const scripts = import.meta.dirname
  const verifyScript = join(scripts, 'delta-task-verify.mjs')
  const selectScript = join(scripts, 'delta-task-select.mjs')

  interface Evidence {
    source_sha: string
    command: string
    test_entry: string
    environment: string
    exit_status: number
    result: 'passed' | 'failed'
    artifact_digest: string | null
    recorded_at: string
    pr: number | null
  }

  interface Acceptance {
    id: string
    description: string
    test_entry: string | null
    commands: string[]
    inputs: string[]
    evidence: Evidence[]
  }

  interface Task {
    id: string
    name: string
    depends_on: string[]
    parent?: string
    status: string
    pr: { number: number; state: 'open' | 'merged' | 'closed' } | null
    blocked_reason: string | null
    acceptance: Acceptance[]
  }

  interface TaskState {
    schema_version: number
    repository: string
    target_branch: string
    created_at: string
    last_updated: string
    tasks: Task[]
  }

  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  function tempRoot(): string {
    const root = mkdtempSync(join(tmpdir(), 'delta-task-'))
    roots.push(root)
    return root
  }

  function run(script: string, args: string[], cwd: string) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  }

  function git(root: string, args: string[]): string {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
    return result.stdout.trim()
  }

  function initRepo(root: string): void {
    git(root, ['init', '-q'])
    git(root, ['config', 'user.email', 'delta-task'])
    git(root, ['config', 'user.name', 'Delta Task Test'])
    writeFileSync(join(root, 'input.ts'), 'export const value = 1\n')
    git(root, ['add', '.'])
    git(root, ['commit', '-qm', 'init'])
  }

  function headSha(root: string): string {
    return git(root, ['rev-parse', 'HEAD'])
  }

  function commitAll(root: string, message: string): void {
    git(root, ['add', '-A'])
    git(root, ['commit', '-qm', message])
  }

  function acceptance(overrides: Partial<Acceptance> = {}): Acceptance {
    return {
      id: 'T01-A01',
      description: 'behavior is verified',
      test_entry: 'inline',
      commands: ['node -e "process.exit(0)"'],
      inputs: [],
      evidence: [],
      ...overrides,
    }
  }

  function task(overrides: Partial<Task> = {}): Task {
    return {
      id: 'T01',
      name: 'test task',
      depends_on: [],
      status: 'pending',
      pr: null,
      blocked_reason: null,
      acceptance: [acceptance()],
      ...overrides,
    }
  }

  function state(tasks: Task[]): TaskState {
    return {
      schema_version: 2,
      repository: 'https://github.com/fongap-labs/delta',
      target_branch: 'dev',
      created_at: '2026-12-11T00:00:00.000Z',
      last_updated: '2026-12-11T00:00:00.000Z',
      tasks,
    }
  }

  function writeState(root: string, value: TaskState): void {
    writeFileSync(join(root, 'delta-tasks.json'), `${JSON.stringify(value, null, 2)}\n`)
  }

  function readState(root: string): TaskState {
    return JSON.parse(readFileSync(join(root, 'delta-tasks.json'), 'utf8')) as TaskState
  }

  function validEvidence(root: string, overrides: Partial<Evidence> = {}): Evidence {
    return {
      source_sha: headSha(root),
      command: 'node -e "process.exit(0)"',
      test_entry: 'inline',
      environment: 'test',
      exit_status: 0,
      result: 'passed',
      artifact_digest: null,
      recorded_at: '2026-12-11T00:00:00.000Z',
      pr: null,
      ...overrides,
    }
  }

  describe('validation', () => {
    it('accepts a consistent record', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task({ status: 'in_progress' })]))
      const result = run(verifyScript, ['--root', root, '--validate'], root)
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('1 tasks verified')
    })

    it('rejects duplicate task ids', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task(), task()]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('duplicate task id: T01')
    })

    it('rejects an unknown dependency', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task({ depends_on: ['T99'] })]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('depends on unknown task T99')
    })

    it('rejects a dependency cycle', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([
        task({ id: 'T01', depends_on: ['T02'] }),
        task({ id: 'T02', depends_on: ['T01'] }),
      ]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('dependency cycle detected')
    })

    it('rejects a blocked task without a reason', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task({ status: 'blocked' })]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('blocked tasks need a blocked_reason')
    })

    it('rejects a passed task without evidence', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task({ status: 'passed' })]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('passed task has no evidence')
    })

    it('accepts a passed task whose evidence is bound to the current HEAD', () => {
      const root = tempRoot()
      initRepo(root)
      const verified = task({ status: 'passed' })
      verified.acceptance[0]!.evidence.push(validEvidence(root))
      writeState(root, state([verified]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(0)
    })

    it('rejects evidence whose declared inputs changed after the recorded SHA', () => {
      const root = tempRoot()
      initRepo(root)
      const source = headSha(root)
      writeFileSync(join(root, 'input.ts'), 'export const value = 2\n')
      commitAll(root, 'change input')
      const verified = task({ status: 'passed' })
      verified.acceptance[0] = acceptance({
        inputs: ['input.ts'],
        evidence: [validEvidence(root, { source_sha: source })],
      })
      writeState(root, state([verified]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('acceptance inputs changed since')
    })

    it('rejects evidence for a command the acceptance item does not declare', () => {
      const root = tempRoot()
      initRepo(root)
      const verified = task({ status: 'passed' })
      verified.acceptance[0]!.evidence.push(validEvidence(root, { command: 'node -e "process.exit(9)"' }))
      writeState(root, state([verified]))
      const result = run(verifyScript, ['--root', root], root)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('command is not declared by acceptance')
    })
  })

  describe('selection', () => {
    it('selects the lowest ready leaf task and skips open PRs and parents', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([
        task({ id: 'G2', name: 'second' }),
        task({ id: 'G10', name: 'tenth' }),
        task({ id: 'G11', name: 'open PR', status: 'pr_open', pr: { number: 7, state: 'open' } }),
        task({ id: 'G12', name: 'parent' }),
        task({ id: 'G12.01', name: 'child', parent: 'G12' }),
      ]))
      const result = run(selectScript, ['--root', root, '--json'], root)
      expect(result.status).toBe(0)
      const selected = JSON.parse(result.stdout) as { task_id: string }
      expect(selected.task_id).toBe('G2')
    })

    it('keeps an in-progress task selectable while its PR is open', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([
        task({ id: 'G01', status: 'in_progress', pr: { number: 9, state: 'open' } }),
      ]))
      const result = run(selectScript, ['--root', root, '--json'], root)
      expect(result.status).toBe(0)
      expect((JSON.parse(result.stdout) as { task_id: string }).task_id).toBe('G01')
    })

    it('advances only after dependencies pass', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([
        task({
          id: 'G01',
          status: 'passed',
          acceptance: [acceptance({ evidence: [validEvidence(root)] })],
        }),
        task({ id: 'G02', depends_on: ['G01'] }),
      ]))
      const result = run(selectScript, ['--root', root, '--json'], root)
      expect(result.status).toBe(0)
      expect((JSON.parse(result.stdout) as { task_id: string }).task_id).toBe('G02')
    })
  })

  describe('evidence recording', () => {
    it('records a passing run and derives the passed status from it', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task()]))
      commitAll(root, 'task record')
      const recorded = run(verifyScript, ['--root', root, '--record', 'T01'], root)
      expect(recorded.status).toBe(0)
      expect(recorded.stdout).toContain('T01/T01-A01: passed')
      const afterRecord = readState(root)
      expect(afterRecord.tasks[0]!.acceptance[0]!.evidence).toHaveLength(1)
      expect(afterRecord.tasks[0]!.acceptance[0]!.evidence[0]).toMatchObject({
        source_sha: headSha(root),
        result: 'passed',
        exit_status: 0,
      })
      expect(afterRecord.tasks[0]!.acceptance[0]!.evidence[0]!.artifact_digest).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(run(verifyScript, ['--root', root, '--record', 'T01'], root).status).toBe(0)
      expect(readState(root).tasks[0]!.acceptance[0]!.evidence).toHaveLength(2)
      expect(run(verifyScript, ['--root', root, '--sync'], root).status).toBe(0)
      expect(readState(root).tasks[0]!.status).toBe('passed')
    })

    it('records a failing run and never lets it satisfy a passed task', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task({
        acceptance: [acceptance({ commands: ['node -e "process.exit(3)"'] })],
      })]))
      commitAll(root, 'task record')
      const recorded = run(verifyScript, ['--root', root, '--record', 'T01'], root)
      expect(recorded.status).toBe(1)
      expect(recorded.stdout).toContain('T01/T01-A01: failed')
      const afterRecord = readState(root)
      expect(afterRecord.tasks[0]!.acceptance[0]!.evidence[0]).toMatchObject({ result: 'failed', exit_status: 3 })
      afterRecord.tasks[0]!.status = 'passed'
      writeState(root, afterRecord)
      const validated = run(verifyScript, ['--root', root], root)
      expect(validated.status).toBe(1)
      expect(validated.stderr).toContain('no valid passing evidence')
    })

    it('downgrades a passed task once its evidence inputs change', () => {
      const root = tempRoot()
      initRepo(root)
      writeState(root, state([task({ acceptance: [acceptance({ inputs: ['input.ts'] })] })]))
      commitAll(root, 'task record')
      expect(run(verifyScript, ['--root', root, '--record', 'T01'], root).status).toBe(0)
      expect(run(verifyScript, ['--root', root, '--sync'], root).status).toBe(0)
      expect(readState(root).tasks[0]!.status).toBe('passed')
      writeFileSync(join(root, 'input.ts'), 'export const value = 3\n')
      commitAll(root, 'change verified input')
      expect(run(verifyScript, ['--root', root, '--sync'], root).status).toBe(0)
      expect(readState(root).tasks[0]!.status).toBe('verification_pending')
    })
  })
})
