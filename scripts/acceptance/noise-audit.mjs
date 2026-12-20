/**
 * Repeatable engineering-noise audit evidence for G69.
 *
 * Scans tracked repository files for missing package.json script targets,
 * unreferenced maintenance scripts, unreferenced production source files, and
 * records source/package/language/duplication metrics. It fails only on
 * concrete dead-reference findings, not on reviewed metrics.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'

const ROOT = process.cwd()
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml', '.sh', '.ps1'])
const SKIPPED_LARGE = new Set(['pnpm-lock.yaml'])

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
}

function isTextCandidate(file) {
  if (file.startsWith('docs/assets/') || file.startsWith('snapshots/') || file.includes('/tests/fixtures/')) return false
  if (file.startsWith('scripts/dependency-catalog/package-lock.json')) return false
  if (!TEXT_EXTENSIONS.has(extname(file))) return false
  if (file === 'delta-tasks.json') return true
  try {
    return statSync(file).size <= 4 * 1024 * 1024
  } catch {
    return false
  }
}

function isScriptFile(file) {
  return file.startsWith('scripts/')
    && ['.ts', '.mjs', '.js', '.sh', '.ps1'].includes(extname(file))
    && !file.endsWith('.spec.ts')
    && !file.endsWith('.d.ts')
    && !file.includes('.fixture.')
}

function isProductionSource(file) {
  const inPackage = /^packages\/[^/]+\/[^/]+\/src\/.*\.(?:ts|tsx)$/u.test(file)
  const inApp = /^apps\/[^/]+\/src\/.*\.(?:ts|tsx)$/u.test(file)
  if (!inPackage && !inApp) return false
  if (/\.(?:spec|test|d)\.tsx?$/u.test(file) || file.endsWith('.fixture.ts') || file.includes('/locale')) return false
  const base = basename(file, extname(file))
  if (['index', 'startup', 'bin', 'main', 'types', 'constants', 'schema'].includes(base)) return false
  return !base.startsWith('apply')
}

function scriptTargets(scripts) {
  const tokenPattern = /(?:^|[\s"'=])((?:\.\/)?(?:scripts|apps|packages)\/[^\s"'`;|&]+?\.(?:[cm]?[jt]s|sh|ps1))(?=$|[\s"'`;|&])/gu
  const targets = []
  for (const [name, command] of Object.entries(scripts)) {
    for (const match of command.matchAll(tokenPattern)) {
      targets.push({ name, path: match[1].replace(/^\.\//u, '') })
    }
  }
  return targets
}

function cloneMetric() {
  const run = spawnSync(process.execPath, ['node_modules/jscpd/run-jscpd.js', '--config', '.jscpd.json', 'packages', 'scripts'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const matched = output.match(/Found (\d+) clones/u)
  if (matched === null) throw new Error(`jscpd did not report a clone count (exit ${run.status}): ${output.slice(-2000)}`)
  return Number(matched[1])
}

const files = trackedFiles()
const texts = new Map()
for (const file of files) {
  if (!isTextCandidate(file)) continue
  texts.set(file, readFileSync(file, 'utf8'))
}

const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
const missingScriptTargets = scriptTargets(packageJson.scripts ?? {})
  .filter(target => !existsSync(target.path))
  .map(target => `${target.name} -> ${target.path}`)

const scripts = files.filter(isScriptFile)
const unreferencedScripts = []
for (const file of scripts) {
  const stem = basename(file, extname(file))
  if (stem === 'delta-verify') continue
  let referenced = false
  for (const [other, text] of texts) {
    if (other === file) continue
    if (text.includes(stem)) {
      referenced = true
      break
    }
  }
  if (!referenced) unreferencedScripts.push(file)
}

const sourceTexts = new Map([...texts].filter(([file]) => file !== 'delta-tasks.json'))
const unreferencedProductionSources = []
for (const file of files.filter(isProductionSource)) {
  const stem = basename(file, extname(file))
  let referenced = false
  for (const [other, text] of sourceTexts) {
    if (other === file) continue
    if (text.includes(stem)) {
      referenced = true
      break
    }
  }
  if (!referenced) unreferencedProductionSources.push(file)
}

let trackedBytes = 0
const languageCounts = {}
let productionSourceLines = 0
for (const file of files) {
  try {
    trackedBytes += statSync(file).size
  } catch (error) { void error } // deleted working-tree files are counted by git only
  const ext = extname(file).replace(/^\./u, '') || '(none)'
  languageCounts[ext] = (languageCounts[ext] ?? 0) + 1
  if (isProductionSource(file)) {
    try {
      productionSourceLines += readFileSync(file, 'utf8').split(/\r?\n/u).length
    } catch (error) { void error } // ignore files removed in the working tree
  }
}

const metrics = {
  trackedFiles: files.length,
  trackedBytes,
  workspacePackages: files.filter(file => /^packages\/[^/]+\/[^/]+\/package\.json$/u.test(file)).length,
  rootScripts: Object.keys(packageJson.scripts ?? {}).length,
  scriptsAudited: scripts.length,
  productionSourceFiles: files.filter(isProductionSource).length,
  productionSourceLines,
  duplicateClones: cloneMetric(),
  languages: Object.fromEntries(Object.entries(languageCounts).sort(([left], [right]) => left.localeCompare(right))),
}

const report = {
  status: missingScriptTargets.length === 0 && unreferencedScripts.length === 0 && unreferencedProductionSources.length === 0
    ? 'passed'
    : 'failed',
  missingScriptTargets,
  unreferencedScripts,
  unreferencedProductionSources,
  metrics,
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
if (report.status !== 'passed') process.exitCode = 1
