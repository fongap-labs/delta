/**
 * Pure DSH upstream mirror synchronizer for `engine/dsh`.
 *
 * Action Worker supplies the observed official default-branch HEAD and SHA.
 * The legacy tag input is retained only for the coordinated transition.
 * This command verifies source identity, audits workflow triggers, and updates the mirror
 * branch with an expected-old-ref check. It never edits `engine/lock.json`,
 * production build inputs, or any other product branch.
 *
 * Usage:
 *   node engine/mirror/dsh-engine-mirror.mjs \
 *     --candidate-ref refs/heads/master --candidate-sha <full-sha>
 *   node scripts/acceptance/dsh-engine-mirror.mjs --self-test
 *
 * Environment:
 *   AW_DSH_MIRROR_TOKEN  scoped branch writer token for the target repository.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'


const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SOURCE_REPOSITORY = 'deepseek-ai/deepseek-harness'
const SOURCE_URL = `https://github.com/${SOURCE_REPOSITORY}.git`
const TARGET_REPOSITORY = 'fongap-labs/delta'
const TARGET_URL = `https://github.com/${TARGET_REPOSITORY}.git`
const MIRROR_BRANCH = 'engine/dsh'
const MIRROR_REF = `refs/heads/${MIRROR_BRANCH}`
const RELEASE_TAG_PREFIX = 'dsh-v'
const SNAPSHOT_SUBJECT = 'Delta DSH engine snapshot'
const SNAPSHOT_FORMAT = 'delta-dsh-engine-v1'
const HEAD_SNAPSHOT_FORMAT = 'delta-dsh-engine-v2'
const FULL_SHA = /^[0-9a-f]{40}$/u
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u
const TOKEN_ENV = 'AW_DSH_MIRROR_TOKEN'
const GIT_TIMEOUT_MS = 900_000
const MAX_BUFFER = 64 * 1024 * 1024

function assertCandidateIdentity(tag, expectedSha, actualSha) {
  if (typeof tag !== 'string' || !tag || tag.startsWith('-')) throw new Error('candidate tag is invalid')
  execFileSync('git', ['check-ref-format', `refs/tags/${tag}`], { stdio: 'ignore' })
  if (!FULL_SHA.test(expectedSha ?? '') || !FULL_SHA.test(actualSha ?? '') || expectedSha !== actualSha) {
    throw new Error('candidate tag does not resolve to supplied full SHA')
  }
}

const KNOWN_EVENTS = new Set([
  'branch_protection_rule', 'check_run', 'check_suite', 'create', 'delete',
  'deployment', 'deployment_status', 'discussion', 'discussion_comment', 'fork',
  'gollum', 'issue_comment', 'issues', 'label', 'merge_group', 'milestone',
  'page_build', 'public', 'pull_request', 'pull_request_review',
  'pull_request_review_comment', 'pull_request_target', 'push',
  'registry_package', 'release', 'repository_dispatch', 'schedule', 'status',
  'watch', 'workflow_call', 'workflow_dispatch', 'workflow_run',
])
const PUSH_FILTER_KEYS = new Set([
  'branches', 'branches-ignore', 'tags', 'tags-ignore', 'paths', 'paths-ignore',
])

export class MirrorError extends Error {
  /**
   * @param {string} code stable machine-readable error code
   * @param {string} message English diagnostic without credentials
   * @param {number} exitCode process exit code
   * @param {'BLOCKED'|'FAIL'|'WAITING_APPROVAL'} status mirror status
   */
  constructor(code, message, exitCode, status) {
    super(message)
    this.name = 'MirrorError'
    this.code = code
    this.exitCode = exitCode
    this.status = status
  }
}

function versionParts(version) {
  if (typeof version !== 'string' || version.length > 128) return null
  const match = VERSION.exec(version)
  if (match === null) return null
  const prerelease = match[4]?.split('.') ?? []
  if (prerelease.some(identifier => /^\d+$/u.test(identifier) && identifier.length > 1 && identifier.startsWith('0'))) return null
  return { core: match.slice(1, 4).map(value => BigInt(value)), prerelease }
}

function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  if (a === null || b === null) {
    throw new MirrorError('INVALID_CANDIDATE', 'candidate version is invalid.', 65, 'BLOCKED')
  }
  for (let index = 0; index < a.core.length; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    if (a.prerelease.length === b.prerelease.length) return 0
    return a.prerelease.length === 0 ? 1 : -1
  }
  for (let index = 0; index < Math.min(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftIdentifier = a.prerelease[index]
    const rightIdentifier = b.prerelease[index]
    if (leftIdentifier === rightIdentifier) continue
    const leftNumeric = /^\d+$/u.test(leftIdentifier)
    const rightNumeric = /^\d+$/u.test(rightIdentifier)
    if (leftNumeric && rightNumeric) {
      const leftValue = BigInt(leftIdentifier)
      const rightValue = BigInt(rightIdentifier)
      return leftValue < rightValue ? -1 : 1
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return leftIdentifier < rightIdentifier ? -1 : 1
  }
  if (a.prerelease.length === b.prerelease.length) return 0
  return a.prerelease.length < b.prerelease.length ? -1 : 1
}

function invalidWorkflow(reason) {
  return { safe: false, events: [], reason }
}

function stripYamlComment(raw) {
  let quote = null
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index]
    if (quote !== null) {
      if (character === quote) {
        if (quote === '\'' && raw[index + 1] === '\'') index += 1
        else quote = null
      } else if (quote === '"' && character === '\\') index += 1
      continue
    }
    if (character === '\'' || character === '"') {
      quote = character
      continue
    }
    if (character === '#' && (index === 0 || /\s/u.test(raw[index - 1]))) {
      return raw.slice(0, index).trimEnd()
    }
  }
  return raw.trimEnd()
}

function unquoteScalar(raw, label) {
  const value = raw.trim()
  if (value.startsWith('\'') || value.startsWith('"')) {
    const quote = value[0]
    if (value.length < 2 || !value.endsWith(quote)) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} has an unterminated quoted scalar.`, 67, 'BLOCKED')
    }
    const inner = value.slice(1, -1)
    if (quote === '\'') return inner.replaceAll('\'\'', '\'')
    try {
      return JSON.parse(value)
    } catch {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} has an unsupported double-quoted scalar.`, 67, 'BLOCKED')
    }
  }
  if (value.includes('\'') || value.includes('"')) {
    throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} has an unsupported quoted scalar.`, 67, 'BLOCKED')
  }
  return value
}

function parseInlineList(raw, label) {
  const value = raw.trim()
  if (!value.startsWith('[') || !value.endsWith(']')) {
    throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} must be an inline YAML list.`, 67, 'BLOCKED')
  }
  const inner = value.slice(1, -1).trim()
  if (inner === '') return []
  const items = []
  let current = ''
  let quote = null
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index]
    if (quote !== null) {
      current += character
      if (character === quote) {
        if (quote === '\'' && inner[index + 1] === '\'') {
          current += inner[++index]
        } else {
          quote = null
        }
      } else if (quote === '"' && character === '\\') {
        current += inner[++index] ?? ''
      }
      continue
    }
    if (character === '\'' || character === '"') {
      quote = character
      current += character
      continue
    }
    if (character === ',') {
      if (current.trim() === '') {
        throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} contains an empty list item.`, 67, 'BLOCKED')
      }
      items.push(unquoteScalar(current, label))
      current = ''
      continue
    }
    if ('[]{}'.includes(character)) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} contains a nested structure.`, 67, 'BLOCKED')
    }
    current += character
  }
  if (quote !== null || current.trim() === '') {
    throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} contains an invalid list item.`, 67, 'BLOCKED')
  }
  items.push(unquoteScalar(current, label))
  return items
}

function leadingSpaces(line, label) {
  const match = /^( *)/u.exec(line)
  if (line.includes('\t')) {
    throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} uses a tab indentation.`, 67, 'BLOCKED')
  }
  return match[1].length
}

function parseListBlock(lines, parentIndent, rest, label) {
  if (rest !== '') {
    return parseInlineList(rest, label)
  }
  const meaningful = lines
    .map((line, index) => ({ line, index, text: stripYamlComment(line).trimEnd() }))
    .filter(item => item.text.trim() !== '')
  if (meaningful.length === 0) return []
  const indent = Math.min(...meaningful.map(item => leadingSpaces(item.text, label)))
  if (indent <= parentIndent) return []
  const items = []
  for (const item of meaningful) {
    const itemIndent = leadingSpaces(item.text, label)
    if (itemIndent !== indent) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} has an unsupported nested list.`, 67, 'BLOCKED')
    }
    const match = /^-(\s+(.*))?$/u.exec(item.text.slice(indent))
    if (match === null) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} must be a YAML list.`, 67, 'BLOCKED')
    }
    const rawValue = (match[2] ?? '').trim()
    if (rawValue === '' || rawValue.startsWith('[') || rawValue.startsWith('{')) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} has an unsupported list item.`, 67, 'BLOCKED')
    }
    items.push(unquoteScalar(rawValue, label))
  }
  return items
}

function mappingEntries(lines, label) {
  const meaningful = lines
    .map((line, index) => ({ line, index, text: stripYamlComment(line).trimEnd() }))
    .filter(item => item.text.trim() !== '')
  if (meaningful.length === 0) return []
  const indent = Math.min(...meaningful.map(item => leadingSpaces(item.text, label)))
  const entries = []
  for (let index = 0; index < meaningful.length; index += 1) {
    const item = meaningful[index]
    const itemIndent = leadingSpaces(item.text, label)
    if (itemIndent !== indent) continue
    const match = /^([A-Za-z0-9_./-]+)\s*:\s*(.*)$/u.exec(item.text.slice(indent))
    if (match === null) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} is not a supported YAML mapping.`, 67, 'BLOCKED')
    }
    const entry = { key: match[1], rest: match[2].trim(), indent, childLines: [] }
    for (let later = index + 1; later < meaningful.length; later += 1) {
      const candidate = meaningful[later]
      if (leadingSpaces(candidate.text, label) <= indent) break
      entry.childLines.push(candidate.text)
    }
    entries.push(entry)
  }
  return entries
}

/**
 * Whether a GitHub branch filter pattern can match the mirror branch.
 * Patterns with unknown or broad forms fail closed.
 */
export function patternCanMatchBranch(pattern, mirrorBranch = MIRROR_BRANCH) {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.startsWith('!')) return true
  if (/[\s]/u.test(pattern)) return true
  let literalPrefix = ''
  for (const character of pattern) {
    if ('*?[]{}+'.includes(character)) break
    literalPrefix += character
  }
  if (literalPrefix === '') return true
  if (literalPrefix === pattern) return pattern === mirrorBranch
  return mirrorBranch.startsWith(literalPrefix)
}

function pushCouldMatchBranch(entry, label, mirrorBranch) {
  if (entry.rest !== '') return true
  if (entry.childLines.length === 0) return true
  const filters = mappingEntries(entry.childLines, `${label} push filters`)
  const keys = new Set()
  let branchPatterns = null
  for (const filter of filters) {
    if (!PUSH_FILTER_KEYS.has(filter.key)) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} push uses an unsupported filter ${filter.key}.`, 67, 'BLOCKED')
    }
    if (keys.has(filter.key)) {
      throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} push repeats filter ${filter.key}.`, 67, 'BLOCKED')
    }
    keys.add(filter.key)
    if (filter.key === 'branches' || filter.key === 'branches-ignore') {
      const patterns = parseListBlock(filter.childLines, filter.indent, filter.rest, `${label} push.${filter.key}`)
      if (patterns.length === 0) {
        throw new MirrorError('UNSAFE_UPSTREAM_WORKFLOW', `${label} push.${filter.key} is empty.`, 67, 'BLOCKED')
      }
      if (filter.key === 'branches-ignore') branchPatterns = { ignore: true, patterns }
      else branchPatterns = { ignore: false, patterns }
    }
  }
  if (keys.has('branches-ignore')) return true
  if (branchPatterns !== null) {
    return branchPatterns.patterns.some(pattern => patternCanMatchBranch(pattern, mirrorBranch))
  }
  if (keys.has('tags') || keys.has('tags-ignore')) return false
  return true
}

/**
 * Inspect one upstream workflow for automatic triggers that a push to the
 * mirror branch would execute. Any ambiguous YAML fails closed.
 */
export function inspectMirrorWorkflow(source, mirrorBranch = MIRROR_BRANCH) {
  if (typeof source !== 'string' || source.length === 0) return invalidWorkflow('empty workflow')
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  let onIndex = -1
  let onRest = ''
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '' || /^\s*#/u.test(line)) continue
    if (/^\s/u.test(line)) continue
    const match = /^([A-Za-z0-9_'"-]+)\s*:\s*(.*)$/u.exec(line)
    if (match === null) return invalidWorkflow('unsupported top-level YAML line')
    const key = match[1].replace(/^['"]|['"]$/gu, '')
    if (key !== 'on') continue
    if (onIndex !== -1) return invalidWorkflow('duplicate on key')
    onIndex = index
    onRest = stripYamlComment(match[2])
  }
  if (onIndex === -1) return invalidWorkflow('missing on trigger')

  let end = lines.length
  for (let index = onIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '' || /^\s*#/u.test(line)) continue
    if (!/^\s/u.test(line)) {
      end = index
      break
    }
  }
  const block = lines.slice(onIndex + 1, end)
  const events = []

  const validateEvents = list => {
    for (const event of list) {
      if (!KNOWN_EVENTS.has(event)) return invalidWorkflow(`unknown event ${event}`)
      if (event === 'push') return invalidWorkflow('unfiltered push trigger')
      events.push(event)
    }
    return null
  }

  if (onRest !== '') {
    if (onRest === '|' || onRest === '>' || onRest.startsWith('|') || onRest.startsWith('>')) {
      return invalidWorkflow('unsupported block scalar trigger')
    }
    if (block.some(line => line.trim() !== '' && !/^\s*#/u.test(line))) {
      return invalidWorkflow('unexpected trigger block content')
    }
    try {
      if (onRest.startsWith('[')) {
        const failure = validateEvents(parseInlineList(onRest, 'on'))
        if (failure !== null) return failure
      } else {
        const event = unquoteScalar(onRest, 'on')
        if (!KNOWN_EVENTS.has(event)) return invalidWorkflow(`unknown event ${event}`)
        if (event === 'push') return invalidWorkflow('unfiltered push trigger')
        events.push(event)
      }
    } catch (error) {
      if (error instanceof MirrorError) return invalidWorkflow(error.message)
      throw error
    }
    return { safe: true, events, reason: null }
  }

  const meaningful = block
    .map(line => stripYamlComment(line).trimEnd())
    .filter(line => line.trim() !== '')
  if (meaningful.length === 0) return invalidWorkflow('empty on trigger block')
  try {
    for (const line of meaningful) leadingSpaces(line, 'on block')
  } catch (error) {
    if (error instanceof MirrorError) return invalidWorkflow(error.message)
    throw error
  }
  if (meaningful[0].trimStart().startsWith('-')) {
    try {
      const items = parseListBlock(block, 0, '', 'on')
      const failure = validateEvents(items)
      if (failure !== null) return failure
    } catch (error) {
      if (error instanceof MirrorError) return invalidWorkflow(error.message)
      throw error
    }
    return { safe: true, events, reason: null }
  }

  try {
    const entries = mappingEntries(block, 'on')
    for (const entry of entries) {
      if (!KNOWN_EVENTS.has(entry.key)) return invalidWorkflow(`unknown event ${entry.key}`)
      events.push(entry.key)
      if (entry.key === 'push') {
        if (pushCouldMatchBranch(entry, 'on', mirrorBranch)) {
          return invalidWorkflow(`push trigger can run on ${mirrorBranch}`)
        }
      }
    }
  } catch (error) {
    if (error instanceof MirrorError) return invalidWorkflow(error.message)
    throw error
  }
  return { safe: true, events, reason: null }
}

/** Fail-closed predicate used by the mirror sync and tests. */
export function isSafeMirrorWorkflow(source, mirrorBranch = MIRROR_BRANCH) {
  return inspectMirrorWorkflow(source, mirrorBranch).safe
}

function sanitize(text, token) {
  let value = String(text ?? '')
  if (typeof token === 'string' && token.length > 0) value = value.replaceAll(token, '[REDACTED]')
  return value.replace(/(?:github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]+)/gu, '[REDACTED]')
}

function gitRun(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: 'utf8',
    input: options.input,
    maxBuffer: MAX_BUFFER,
    timeout: options.timeout ?? GIT_TIMEOUT_MS,
    windowsHide: true,
  })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  }
}

function gitOrThrow(args, options = {}, errorCode = 'GIT_COMMAND_FAILED', exitCode = 1, status = 'FAIL') {
  const result = gitRun(args, options)
  if (result.error !== undefined || result.status !== 0) {
    const diagnostic = sanitize(result.stderr || result.stdout || result.error?.message || '', options.token)
      .split(/\r?\n/u).map(line => line.trim()).filter(Boolean).slice(-6).join(' | ').slice(0, 1200)
    throw new MirrorError(errorCode, `git ${args[0]} failed${diagnostic ? `: ${diagnostic}` : ''}.`, exitCode, status)
  }
  return result.stdout.trim()
}

function remoteLines(url, patterns, options = {}) {
  const output = gitOrThrow(
    ['ls-remote', url, ...patterns],
    { ...options, timeout: options.timeout ?? 60_000 },
    'REMOTE_UNAVAILABLE',
    1,
    'FAIL',
  )
  const lines = output.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const entries = new Map()
  for (const line of lines) {
    const parts = line.split('\t')
    if (parts.length !== 2 || !FULL_SHA.test(parts[0]) || !patterns.includes(parts[1])) {
      throw new MirrorError('REMOTE_RESPONSE_INVALID', `Remote ${url} returned an unexpected ref line.`, 1, 'FAIL')
    }
    if (entries.has(parts[1]) && entries.get(parts[1]) !== parts[0]) {
      throw new MirrorError('REMOTE_RESPONSE_INVALID', `Remote ${url} returned conflicting refs.`, 1, 'FAIL')
    }
    entries.set(parts[1], parts[0])
  }
  return entries
}

function resolveUpstreamTag(sourceUrl, tag, options = {}) {
  const directRef = `refs/tags/${tag}`
  const peeledRef = `refs/tags/${tag}^{}`
  const entries = remoteLines(sourceUrl, [directRef, peeledRef], options)
  const direct = entries.get(directRef)
  const peeled = entries.get(peeledRef)
  if (direct === undefined && peeled === undefined) {
    throw new MirrorError('UPSTREAM_TAG_MISSING', `${tag} does not exist in the official upstream repository.`, 67, 'BLOCKED')
  }
  if (peeled !== undefined && direct === undefined) {
    throw new MirrorError('UPSTREAM_TAG_INVALID', `${tag} has an incomplete remote tag identity.`, 65, 'BLOCKED')
  }
  return peeled ?? direct
}

function isHeadRef(ref) {
  return typeof ref === 'string' && /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/u.test(ref)
    && !ref.includes('..') && ref.slice('refs/heads/'.length).split('/').every(part =>
      part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock') && !part.endsWith('.'))
}

function resolveUpstreamHead(sourceUrl, options = {}) {
  const raw = gitOrThrow(['-c', 'credential.helper=', 'ls-remote', '--symref', sourceUrl, 'HEAD'],
    { ...options, timeout: 60_000 }, 'REMOTE_UNAVAILABLE', 1, 'FAIL')
  const lines = raw.split(/\r?\n/u)
  const symbolic = /^ref: (refs\/heads\/[^\t]+)\tHEAD$/u.exec(lines[0] ?? '')
  const commit = /^([0-9a-f]{40})\tHEAD$/u.exec(lines[1] ?? '')
  if (lines.length !== 2 || !symbolic || !isHeadRef(symbolic[1]) || !commit) {
    throw new MirrorError('UPSTREAM_HEAD_INVALID', 'Official upstream HEAD has no unambiguous branch and commit identity.', 67, 'BLOCKED')
  }
  return { ref: symbolic[1], sha: commit[1] }
}

function assertUpstreamHead(sourceUrl, target, options = {}) {
  const observed = resolveUpstreamHead(sourceUrl, options)
  if (observed.ref !== target.ref || observed.sha !== target.sha) {
    throw new MirrorError('UPSTREAM_HEAD_MOVED', 'Official upstream HEAD changed; the next normal reconciliation will rediscover it.', 67, 'BLOCKED')
  }
}

function readMirrorHead(targetUrl, branch, options = {}) {
  const ref = `refs/heads/${branch}`
  const entries = remoteLines(targetUrl, [ref], options)
  const head = entries.get(ref)
  if (head === undefined) return null
  if (!FULL_SHA.test(head)) {
    throw new MirrorError('MIRROR_HEAD_INVALID', `Mirror ${ref} does not point to a full commit SHA.`, 1, 'FAIL')
  }
  return head
}

/**
 * Validate the immutable candidate identity against live upstream state.
 * Version selection belongs to the existing Action Worker discovery; this
 * check only proves the supplied release identity is internally consistent.
 */
export function validateMirrorTarget(target) {
  const { tag, version, sha, ref } = target ?? {}
  if (ref !== undefined) {
    if (!isHeadRef(ref) || tag !== undefined || version !== undefined || !FULL_SHA.test(sha ?? '')) {
      throw new MirrorError('INVALID_CANDIDATE', 'candidate HEAD ref and full lowercase SHA must be supplied without a tag or version.', 65, 'BLOCKED')
    }
    return { ref, sha }
  }
  if (typeof tag !== 'string' || typeof version !== 'string' || typeof sha !== 'string') {
    throw new MirrorError('INVALID_CANDIDATE', 'candidate tag, version, and commit SHA are required.', 65, 'BLOCKED')
  }
  if (versionParts(version) === null) {
    throw new MirrorError('INVALID_CANDIDATE', 'candidate version is invalid.', 65, 'BLOCKED')
  }
  if (tag !== `${RELEASE_TAG_PREFIX}${version}`) {
    throw new MirrorError('INVALID_CANDIDATE', `candidate tag ${tag} does not match version ${version}.`, 65, 'BLOCKED')
  }
  if (!FULL_SHA.test(sha)) {
    throw new MirrorError('INVALID_CANDIDATE', 'candidate commit SHA must be a full lowercase SHA.', 65, 'BLOCKED')
  }
  return { tag, version, sha }
}

/** Require a write credential before touching an HTTPS target repository. */
export function assertMirrorWriteCredential(targetUrl, token) {
  if (targetUrl.startsWith('https://') && (typeof token !== 'string' || token.length === 0)) {
    throw new MirrorError(
      'MIRROR_WRITE_TOKEN_MISSING',
      `${TOKEN_ENV} is not configured; mirror branch write permission is required.`,
      77,
      'WAITING_APPROVAL',
    )
  }
}

export function mirrorUpdateMode(previousHead, snapshotMatches) {
  if (previousHead === null) return 'create'
  if (!FULL_SHA.test(previousHead)) {
    throw new MirrorError('MIRROR_HEAD_INVALID', 'mirror head is not a full commit SHA.', 1, 'FAIL')
  }
  if (typeof snapshotMatches !== 'boolean') {
    throw new MirrorError('INVALID_SNAPSHOT_STATE', 'snapshot match state must be boolean.', 65, 'BLOCKED')
  }
  return snapshotMatches ? 'unchanged' : 'replace'
}

export function mirrorSnapshotMessage(target, treeSha) {
  if (!FULL_SHA.test(target?.sha ?? '') || !FULL_SHA.test(treeSha ?? '')) {
    throw new MirrorError('INVALID_CANDIDATE', 'snapshot source and tree must be full lowercase SHAs.', 65, 'BLOCKED')
  }
  if (target.ref !== undefined) {
    const identity = validateMirrorTarget(target)
    return [
      SNAPSHOT_SUBJECT,
      '',
      `Snapshot-Format: ${HEAD_SNAPSHOT_FORMAT}`,
      `Upstream-Repository: ${SOURCE_REPOSITORY}`,
      `Upstream-Ref: ${identity.ref}`,
      `Upstream-Commit: ${identity.sha}`,
      `Upstream-Tree: ${treeSha}`,
    ].join('\n')
  }
  return [
    SNAPSHOT_SUBJECT,
    '',
    `Snapshot-Format: ${SNAPSHOT_FORMAT}`,
    `Upstream-Repository: ${SOURCE_REPOSITORY}`,
    `Upstream-Tag: ${target.tag}`,
    `Upstream-Version: ${target.version}`,
    `Upstream-Commit: ${target.sha}`,
    `Upstream-Tree: ${treeSha}`,
  ].join('\n')
}

export function parseMirrorSnapshotMessage(message) {
  if (typeof message !== 'string') return null
  const lines = message.trim().split(/\r?\n/u)
  if (lines[0] !== SNAPSHOT_SUBJECT) return null
  if (lines[1] !== '') {
    throw new MirrorError('MIRROR_SNAPSHOT_INVALID', 'Snapshot commit message has an invalid header.', 67, 'BLOCKED')
  }
  const fields = new Map()
  for (const line of lines.slice(2)) {
    const match = /^([A-Za-z][A-Za-z-]+): (.+)$/u.exec(line)
    if (match === null || fields.has(match[1])) {
      throw new MirrorError('MIRROR_SNAPSHOT_INVALID', 'Snapshot commit message has invalid or duplicate source fields.', 67, 'BLOCKED')
    }
    fields.set(match[1], match[2])
  }
  if (fields.get('Snapshot-Format') === HEAD_SNAPSHOT_FORMAT) {
    const source = {
      format: HEAD_SNAPSHOT_FORMAT, repository: fields.get('Upstream-Repository'),
      ref: fields.get('Upstream-Ref'), sha: fields.get('Upstream-Commit'), tree: fields.get('Upstream-Tree'),
    }
    if (fields.size !== 5 || source.repository !== SOURCE_REPOSITORY || !isHeadRef(source.ref)
      || !FULL_SHA.test(source.sha) || !FULL_SHA.test(source.tree)) {
      throw new MirrorError('MIRROR_SNAPSHOT_INVALID', 'Snapshot HEAD source mapping is invalid.', 67, 'BLOCKED')
    }
    return source
  }
  const expectedFields = [
    'Snapshot-Format',
    'Upstream-Repository',
    'Upstream-Tag',
    'Upstream-Version',
    'Upstream-Commit',
    'Upstream-Tree',
  ]
  if (fields.size !== expectedFields.length || expectedFields.some(field => !fields.has(field))) {
    throw new MirrorError('MIRROR_SNAPSHOT_INVALID', 'Snapshot commit message is missing source mapping fields.', 67, 'BLOCKED')
  }
  const source = {
    format: fields.get('Snapshot-Format'),
    repository: fields.get('Upstream-Repository'),
    tag: fields.get('Upstream-Tag'),
    version: fields.get('Upstream-Version'),
    sha: fields.get('Upstream-Commit'),
    tree: fields.get('Upstream-Tree'),
  }
  if (source.format !== SNAPSHOT_FORMAT || source.repository !== SOURCE_REPOSITORY
    || source.tag !== `${RELEASE_TAG_PREFIX}${source.version}` || versionParts(source.version) === null
    || !FULL_SHA.test(source.sha) || !FULL_SHA.test(source.tree)) {
    throw new MirrorError('MIRROR_SNAPSHOT_INVALID', 'Snapshot commit source mapping is invalid.', 67, 'BLOCKED')
  }
  return source
}

function commitDetails(repository, sha) {
  const raw = gitOrThrow(
    [`--git-dir=${repository}`, 'cat-file', '-p', sha],
    {},
    'MIRROR_COMMIT_UNAVAILABLE',
    1,
    'FAIL',
  )
  const separator = raw.indexOf('\n\n')
  if (separator < 0) {
    throw new MirrorError('MIRROR_COMMIT_INVALID', `Commit ${sha} has no message separator.`, 1, 'FAIL')
  }
  const headers = raw.slice(0, separator).split('\n')
  const tree = headers.find(line => line.startsWith('tree '))?.slice(5)
  const parents = headers.filter(line => line.startsWith('parent ')).map(line => line.slice(7))
  if (!FULL_SHA.test(tree ?? '') || parents.some(parent => !FULL_SHA.test(parent))) {
    throw new MirrorError('MIRROR_COMMIT_INVALID', `Commit ${sha} has invalid tree or parent headers.`, 1, 'FAIL')
  }
  return { tree, parents, message: raw.slice(separator + 2).trim() }
}

function fetchMirrorHead(repository, targetUrl, targetRef, expectedHead, token) {
  const credentialArgs = targetUrl.startsWith('https://')
    ? ['-c', 'credential.helper=!gh auth git-credential']
    : []
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  if (targetUrl.startsWith('https://')) env.GH_TOKEN = token
  const localRef = 'refs/remotes/delta-mirror/current'
  gitOrThrow([
    `--git-dir=${repository}`,
    ...credentialArgs,
    'fetch', '--depth=1', '--no-tags', '--no-recurse-submodules',
    targetUrl,
    `${targetRef}:${localRef}`,
  ], { env, token, timeout: GIT_TIMEOUT_MS }, 'MIRROR_FETCH_FAILED', 1, 'FAIL')
  const fetchedHead = gitOrThrow(
    [`--git-dir=${repository}`, 'rev-parse', localRef],
    {},
    'MIRROR_FETCH_FAILED',
    1,
    'FAIL',
  )
  if (fetchedHead !== expectedHead) {
    throw new MirrorError('MIRROR_CONFLICT', 'Mirror ref changed while its current snapshot was being inspected.', 66, 'BLOCKED')
  }
  return commitDetails(repository, fetchedHead)
}

function previousSourceCommit(mirrorHead, details) {
  const snapshot = parseMirrorSnapshotMessage(details.message)
  if (snapshot === null) return { sha: mirrorHead, tree: details.tree }
  if (details.tree !== snapshot.tree || details.parents.length !== 0) {
    throw new MirrorError('MIRROR_SNAPSHOT_INVALID', 'Previous mirror snapshot does not match its source mapping.', 67, 'BLOCKED')
  }
  return { sha: snapshot.sha, tree: snapshot.tree, version: snapshot.version, ref: snapshot.ref }
}

function assertSourceUpdateIsForward(repository, previousSource, target) {
  const { sha: previousSourceSha, tree: previousTree } = previousSource
  const targetSha = target.sha
  if (previousSource.ref !== undefined && target.ref === undefined) {
    throw new MirrorError('MIRROR_HEAD_MODE_REQUIRED', 'Legacy tag requests cannot replace a HEAD snapshot.', 67, 'BLOCKED')
  }
  if (previousSource.version !== undefined && target.ref === undefined) {
    const versionOrder = compareVersions(previousSource.version, target.version)
    if (versionOrder > 0) {
      throw new MirrorError('MIRROR_VERSION_REGRESSION', 'Selected upstream version is older than the current mirror version.', 67, 'BLOCKED')
    }
    if (versionOrder === 0 && targetSha !== previousSourceSha) {
      throw new MirrorError('MIRROR_VERSION_REUSED', 'Selected upstream version already maps to a different source commit.', 67, 'BLOCKED')
    }
  }
  const present = gitRun([`--git-dir=${repository}`, 'cat-file', '-e', `${previousSourceSha}^{commit}`])
  if (present.status !== 0) {
    throw new MirrorError('NON_FAST_FORWARD_MIRROR', 'Selected upstream source does not include the previous source commit.', 67, 'BLOCKED')
  }
  const sourceTree = gitRun([`--git-dir=${repository}`, 'rev-parse', `${previousSourceSha}^{tree}`])
  if (sourceTree.status !== 0 || sourceTree.stdout.trim() !== previousTree) {
    throw new MirrorError('MIRROR_SOURCE_INVALID', 'Previous mirror source does not match its recorded tree.', 67, 'BLOCKED')
  }
  const ancestor = gitRun([`--git-dir=${repository}`, 'merge-base', '--is-ancestor', previousSourceSha, targetSha])
  if (ancestor.status !== 0) {
    throw new MirrorError('NON_FAST_FORWARD_MIRROR', 'Selected upstream source does not descend from the previous source commit.', 67, 'BLOCKED')
  }
}

function currentSnapshotMatches(mirrorHead, details, target, treeSha) {
  return details.parents.length === 0
    && details.tree === treeSha
    && details.message === mirrorSnapshotMessage(target, treeSha)
    && mirrorHead !== target.sha
}

function snapshotIdentity(input) {
  const actorName = input.actorName ?? process.env.GITHUB_ACTOR
  const actorId = input.actorId ?? process.env.GITHUB_ACTOR_ID
  if (actorName !== undefined || actorId !== undefined) {
    if (typeof actorName !== 'string' || typeof actorId !== 'string'
      || !/^[A-Za-z0-9-]+(?:\[bot\])?$/u.test(actorName) || !/^\d+$/u.test(actorId)) {
      throw new MirrorError('MIRROR_COMMIT_IDENTITY_INVALID', 'GitHub workflow actor identity is invalid.', 65, 'BLOCKED')
    }
    const email = `${actorId}+${actorName}@users.noreply.github.com`
    return {
      GIT_AUTHOR_NAME: actorName,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: actorName,
      GIT_COMMITTER_EMAIL: email,
    }
  }
  const identity = {
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME,
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL,
  }
  if (Object.values(identity).some(value => typeof value !== 'string' || value.length === 0 || /[\r\n]/u.test(value))) {
    throw new MirrorError('MIRROR_COMMIT_IDENTITY_MISSING', 'Git author and committer identity must be configured.', 77, 'WAITING_APPROVAL')
  }
  return identity
}

function createSnapshotCommit(repository, treeSha, message, input) {
  const identity = snapshotIdentity(input)
  const result = gitRun(
    [`--git-dir=${repository}`, 'commit-tree', treeSha, '-F', '-'],
    { env: { ...process.env, ...identity }, input: `${message}\n`, token: input.token },
  )
  if (result.error !== undefined || result.status !== 0) {
    const diagnostic = sanitize(result.stderr || result.stdout || result.error?.message || '', input.token)
      .split(/\r?\n/u).map(line => line.trim()).filter(Boolean).slice(-6).join(' | ').slice(0, 1200)
    throw new MirrorError('MIRROR_SNAPSHOT_CREATE_FAILED', `Cannot create root snapshot${diagnostic ? `: ${diagnostic}` : ''}.`, 1, 'FAIL')
  }
  const snapshotSha = result.stdout.trim()
  if (!FULL_SHA.test(snapshotSha)) {
    throw new MirrorError('MIRROR_SNAPSHOT_CREATE_FAILED', 'Git returned an invalid snapshot commit SHA.', 1, 'FAIL')
  }
  const details = commitDetails(repository, snapshotSha)
  if (details.parents.length !== 0 || details.tree !== treeSha || details.message !== message) {
    throw new MirrorError('MIRROR_SNAPSHOT_INVALID', 'Generated snapshot is not a parentless source-tree copy.', 1, 'FAIL')
  }
  return snapshotSha
}

function workflowFilesAt(repoDir, commit) {
  const output = gitOrThrow(
    [`--git-dir=${repoDir}`, 'ls-tree', '-r', '-z', commit, '--', '.github/workflows'],
    {},
    'UPSTREAM_TREE_UNAVAILABLE',
    1,
    'FAIL',
  )
  const files = []
  for (const entry of output.split('\0').filter(Boolean)) {
    const match = /^(\d+) (\S+) ([0-9a-f]{40})\t(.+)$/u.exec(entry)
    if (match === null) {
      throw new MirrorError('UPSTREAM_TREE_INVALID', 'Cannot parse the upstream workflow tree.', 67, 'BLOCKED')
    }
    const [, mode, type, , path] = match
    if (!/\.ya?ml$/u.test(path)) continue
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) {
      throw new MirrorError('UPSTREAM_WORKFLOW_ENTRY', `Unsupported workflow entry ${path}.`, 67, 'BLOCKED')
    }
    files.push(path)
  }
  return files.sort()
}

function auditWorkflows(repoDir, commit, mirrorBranch) {
  const files = workflowFilesAt(repoDir, commit)
  for (const path of files) {
    const source = gitOrThrow(
      [`--git-dir=${repoDir}`, 'show', `${commit}:${path}`],
      {},
      'UPSTREAM_WORKFLOW_UNAVAILABLE',
      67,
      'BLOCKED',
    )
    const inspection = inspectMirrorWorkflow(source, mirrorBranch)
    if (!inspection.safe) {
      throw new MirrorError(
        'UNSAFE_UPSTREAM_WORKFLOW',
        `${path} is unsafe for mirror pushes: ${inspection.reason}.`,
        67,
        'BLOCKED',
      )
    }
  }
  return files
}

/** Push one parentless snapshot to the mirror ref with an exact expected-old-ref lease. */
export function pushMirrorRef(input) {
  const { repository, targetUrl, targetRef, targetSha, expectedHead, token = '' } = input ?? {}
  if (typeof repository !== 'string' || typeof targetUrl !== 'string' || typeof targetRef !== 'string') {
    throw new MirrorError('INVALID_PUSH_REQUEST', 'Mirror push request is incomplete.', 65, 'BLOCKED')
  }
  if (targetRef !== MIRROR_REF) {
    throw new MirrorError('INVALID_PUSH_REQUEST', `Mirror writes are limited to ${MIRROR_REF}.`, 65, 'BLOCKED')
  }
  if (!FULL_SHA.test(targetSha ?? '') || (expectedHead !== null && !FULL_SHA.test(expectedHead ?? ''))) {
    throw new MirrorError('INVALID_PUSH_REQUEST', 'Mirror push identity is invalid.', 65, 'BLOCKED')
  }
  const details = commitDetails(repository, targetSha)
  const snapshot = parseMirrorSnapshotMessage(details.message)
  if (details.parents.length !== 0 || snapshot === null || details.tree !== snapshot.tree || targetSha === snapshot.sha) {
    throw new MirrorError('INVALID_PUSH_REQUEST', 'Mirror writes require a valid parentless source snapshot.', 65, 'BLOCKED')
  }
  const credentialArgs = targetUrl.startsWith('https://')
    ? ['-c', 'credential.helper=!gh auth git-credential']
    : []
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  if (targetUrl.startsWith('https://')) env.GH_TOKEN = token
  const leaseArgs = [`--force-with-lease=${targetRef}:${expectedHead ?? ''}`]
  const result = gitRun([
    `--git-dir=${repository}`,
    ...credentialArgs,
    'push',
    '--porcelain',
    ...leaseArgs,
    targetUrl,
    `${targetSha}:${targetRef}`,
  ], { env, token, timeout: GIT_TIMEOUT_MS })
  if (result.error !== undefined || result.status !== 0) {
    const output = sanitize(`${result.stdout ?? ''}\n${result.stderr ?? ''}\n${result.error?.message ?? ''}`, token)
    if (/(?:stale info|rejected|non-fast-forward|fetch first|failed to update ref|cannot lock ref)/iu.test(output)) {
      throw new MirrorError(
        'MIRROR_CONFLICT',
        'Mirror ref changed concurrently or its expected old value did not match; no overwrite was performed.',
        66,
        'BLOCKED',
      )
    }
    const diagnostic = output.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).slice(-6).join(' | ').slice(0, 1200)
    throw new MirrorError('MIRROR_PUSH_FAILED', `Mirror push failed${diagnostic ? `: ${diagnostic}` : ''}.`, 1, 'FAIL')
  }
}

/**
 * Synchronize the pure mirror ref to one exact upstream commit.
 *
 * @param {{
 *   tag?: string, version?: string, ref?: string, sha: string,
 *   sourceUrl?: string, targetUrl?: string, mirrorBranch?: string,
 *   token?: string
 * }} input
 */
export function syncDshEngineMirror(input) {
  const target = validateMirrorTarget(input)
  const sourceUrl = input.sourceUrl ?? SOURCE_URL
  const targetUrl = input.targetUrl ?? TARGET_URL
  const mirrorBranch = input.mirrorBranch ?? MIRROR_BRANCH
  const targetRef = `refs/heads/${mirrorBranch}`
  const token = input.token ?? ''
  if (mirrorBranch !== MIRROR_BRANCH) {
    throw new MirrorError('INVALID_MIRROR_BRANCH', 'mirror branch name is invalid.', 65, 'BLOCKED')
  }
  assertMirrorWriteCredential(targetUrl, token)

  const sourceRef = target.ref ?? `refs/tags/${target.tag}`
  const localRef = target.ref === undefined ? sourceRef : 'refs/remotes/upstream/verified-head'
  const targetReport = target.ref === undefined
    ? { tag: target.tag, version: target.version, commit: target.sha }
    : { ref: target.ref, commit: target.sha }
  if (target.ref !== undefined) {
    assertUpstreamHead(sourceUrl, target, { token })
  } else {
    const resolved = resolveUpstreamTag(sourceUrl, target.tag, { token })
    try {
      assertCandidateIdentity(target.tag, target.sha, resolved)
    } catch (error) {
      throw new MirrorError(
        'UPSTREAM_TAG_MISMATCH',
        error instanceof Error ? error.message : String(error),
        67,
        'BLOCKED',
      )
    }
  }
  const previousHead = readMirrorHead(targetUrl, mirrorBranch, { token })
  const repository = mkdtempSync(join(REPOSITORY_ROOT, '.tmp-delta-dsh-engine-mirror-'))
  try {
    gitOrThrow(['init', '--bare', '--quiet', repository], {}, 'MIRROR_WORKSPACE_FAILED', 1, 'FAIL')
    try {
      gitOrThrow([
        `--git-dir=${repository}`,
        'fetch', '--no-tags', '--no-recurse-submodules',
        sourceUrl,
        `${sourceRef}:${localRef}`,
      ], { token, timeout: GIT_TIMEOUT_MS }, 'UPSTREAM_FETCH_FAILED', 1, 'FAIL')
    } catch (error) {
      if (error instanceof MirrorError && /does not exist|not our ref|couldn't find remote ref/iu.test(error.message)) {
        throw new MirrorError(target.ref === undefined ? 'UPSTREAM_TAG_MISSING' : 'UPSTREAM_HEAD_MOVED', `${sourceRef} disappeared during mirror fetch.`, 67, 'BLOCKED')
      }
      throw error
    }
    const fetched = gitOrThrow(
      [`--git-dir=${repository}`, 'rev-parse', `${localRef}^{commit}`],
      {},
      'UPSTREAM_COMMIT_UNAVAILABLE',
      67,
      'BLOCKED',
    )
    if (fetched !== target.sha) {
      throw new MirrorError(
        target.ref === undefined ? 'UPSTREAM_TAG_MOVED' : 'UPSTREAM_HEAD_MOVED',
        `${sourceRef} resolved to ${fetched} during sync, expected ${target.sha}.`,
        67,
        'BLOCKED',
      )
    }
    const objectType = gitOrThrow(
      [`--git-dir=${repository}`, 'cat-file', '-t', target.sha],
      {},
      'UPSTREAM_COMMIT_UNAVAILABLE',
      67,
      'BLOCKED',
    )
    if (objectType !== 'commit') {
      throw new MirrorError('UPSTREAM_TAG_NOT_COMMIT', `${sourceRef} does not resolve to a commit object.`, 67, 'BLOCKED')
    }
    const treeSha = gitOrThrow(
      [`--git-dir=${repository}`, 'rev-parse', `${target.sha}^{tree}`],
      {},
      'UPSTREAM_TREE_UNAVAILABLE',
      1,
      'FAIL',
    )
    const snapshotMessage = mirrorSnapshotMessage(target, treeSha)
    let previousDetails = null
    if (previousHead !== null) {
      previousDetails = fetchMirrorHead(repository, targetUrl, targetRef, previousHead, token)
      const previousSource = previousSourceCommit(previousHead, previousDetails)
      assertSourceUpdateIsForward(repository, previousSource, target)
      if (currentSnapshotMatches(previousHead, previousDetails, target, treeSha)) {
        return {
          status: 'NO_CHANGE',
          branch: mirrorBranch,
          target: targetReport,
          previous_head: previousHead,
          head: previousHead,
          mode: 'unchanged',
          tree: treeSha,
          workflows_checked: 0,
          workflow_changes: [],
        }
      }
    }
    const workflows = auditWorkflows(repository, target.sha, mirrorBranch)
    let workflowChanges = workflows
    if (previousHead !== null && previousDetails !== null) {
      const diffOutput = gitRun([
        `--git-dir=${repository}`,
        'diff', '--name-only', previousHead, target.sha, '--', '.github/workflows',
      ])
      if (diffOutput.status !== 0) {
        throw new MirrorError('UPSTREAM_WORKFLOW_DIFF_FAILED', 'Cannot compare upstream workflow definitions.', 1, 'FAIL')
      }
      workflowChanges = diffOutput.stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).sort()
    }
    const snapshotSha = createSnapshotCommit(repository, treeSha, snapshotMessage, { ...input, token })
    if (target.ref !== undefined) assertUpstreamHead(sourceUrl, target, { token })
    pushMirrorRef({
      repository,
      targetUrl,
      targetRef,
      targetSha: snapshotSha,
      expectedHead: previousHead,
      token,
    })
    const verifiedHead = readMirrorHead(targetUrl, mirrorBranch, { token })
    if (verifiedHead !== snapshotSha) {
      throw new MirrorError(
        'MIRROR_VERIFY_FAILED',
        `Mirror head after push is ${verifiedHead ?? 'missing'}, expected ${snapshotSha}.`,
        1,
        'FAIL',
      )
    }
    return {
      status: 'SYNCED',
      branch: mirrorBranch,
      target: targetReport,
      previous_head: previousHead,
      head: verifiedHead,
      mode: mirrorUpdateMode(previousHead, false),
      tree: treeSha,
      workflows_checked: workflows.length,
      workflow_changes: workflowChanges,
    }
  } finally {
    rmSync(repository, { recursive: true, force: true })
  }
}

function parseArgs(argv) {
  const values = new Map()
  const allowed = new Set(['--candidate-tag', '--candidate-version', '--candidate-sha', '--candidate-ref'])
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index]
    if (name === '--self-test') continue
    if (!allowed.has(name)) throw new MirrorError('INVALID_ARGUMENT', `unknown argument: ${name}.`, 65, 'BLOCKED')
    const value = argv[++index]
    if (value === undefined || value.startsWith('--')) {
      throw new MirrorError('INVALID_ARGUMENT', `${name} requires a value.`, 65, 'BLOCKED')
    }
    if (values.has(name)) throw new MirrorError('INVALID_ARGUMENT', `${name} was supplied more than once.`, 65, 'BLOCKED')
    values.set(name, value)
  }
  const ref = values.get('--candidate-ref')
  const tag = values.get('--candidate-tag')
  const version = values.get('--candidate-version')
  const sha = values.get('--candidate-sha')
  if (ref !== undefined) return validateMirrorTarget({ ref, tag, version, sha })
  if (tag === undefined || version === undefined || sha === undefined) {
    throw new MirrorError(
      'INVALID_ARGUMENT',
      '--candidate-tag, --candidate-version, and --candidate-sha are required.',
      65,
      'BLOCKED',
    )
  }
  return validateMirrorTarget({ tag, version, sha })
}

function selfTest() {
  const safeCases = [
    'on:\n  push:\n    branches: [master]\n',
    'on:\n  push:\n    branches: [main, master]\n',
    'on:\n  push:\n    branches:\n      - master\n',
    "on:\n  push:\n    branches: ['release/dsh-*']\n",
    'on:\n  push:\n    tags:\n      - "dsh-v*"\n',
    'on:\n  workflow_dispatch:\n',
    'on: [workflow_dispatch, pull_request]\n',
    'on:\n  pull_request_target:\n    branches: [master]\n',
  ]
  const unsafeCases = [
    'on: push\n',
    'on:\n  push:\n',
    'on:\n  push: {}\n',
    'on:\n  push:\n    branches: ["*"]\n',
    'on:\n  push:\n    branches: [engine/dsh]\n',
    'on:\n  push:\n    branches: [engine/**]\n',
    'on:\n  push:\n    branches-ignore: [master]\n',
    'on:\n  push:\n    paths: [src/**]\n',
    'on:\n  schedule:\n    - cron: "0 0 * * *"\n  push:\n    branches: [master, engine/dsh]\n',
    'on:\n  pull_request:\n  unknown_event:\n',
    'on:\n  push:\n    branches: [master]\n    custom-filter: [x]\n',
    'not-a-workflow\n',
  ]
  for (const source of safeCases) {
    if (!isSafeMirrorWorkflow(source)) throw new Error(`safe workflow was rejected: ${JSON.stringify(source)}`)
  }
  for (const source of unsafeCases) {
    if (isSafeMirrorWorkflow(source)) throw new Error(`unsafe workflow was accepted: ${JSON.stringify(source)}`)
  }
  if (patternCanMatchBranch('release/dsh-*') || !patternCanMatchBranch('engine/**') || !patternCanMatchBranch('*')) {
    throw new Error('branch pattern matcher did not fail closed')
  }
  if (mirrorUpdateMode(null, false) !== 'create'
    || mirrorUpdateMode('a'.repeat(40), true) !== 'unchanged'
    || mirrorUpdateMode('a'.repeat(40), false) !== 'replace') {
    throw new Error('mirror update mode self-test failed')
  }
  const target = { tag: 'dsh-v1.2.3-rc.1', version: '1.2.3-rc.1', sha: 'a'.repeat(40) }
  validateMirrorTarget(target)
  const tree = 'b'.repeat(40)
  if (parseMirrorSnapshotMessage(mirrorSnapshotMessage(target, tree))?.tree !== tree) {
    throw new Error('snapshot source mapping self-test failed')
  }
  console.log('dsh-engine-mirror: self-test passed')
}

async function main(argv) {
  if (argv.includes('--self-test')) {
    selfTest()
    return 0
  }
  const target = parseArgs(argv)
  const result = syncDshEngineMirror({
    ...target,
    token: process.env[TOKEN_ENV] ?? '',
    actorName: process.env.GITHUB_ACTOR,
    actorId: process.env.GITHUB_ACTOR_ID,
  })
  console.log(JSON.stringify(result, null, 2))
  console.log(`dsh-engine-mirror: ${result.status} ${result.target.ref ?? result.target.tag}@${result.target.commit} mirror=${result.head}`)
  return 0
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    if (error instanceof MirrorError) {
      console.error(`dsh-engine-mirror: ${error.status} ${error.code}: ${error.message}`)
      process.exitCode = error.exitCode
    } else {
      console.error(`dsh-engine-mirror: FAIL UNEXPECTED: ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    }
  }
}
