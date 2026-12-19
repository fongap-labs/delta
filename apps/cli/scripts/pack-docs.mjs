#!/usr/bin/env node
/** Stage repository documentation into the CLI package for pnpm pack, then remove it after pack. */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const repoRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const destination = join(repoRoot, 'apps', 'cli', 'docs')
const source = join(repoRoot, 'docs')
const EXCLUDED = new Set(['persistence-changes'])

export function stagePackDocs(target = destination, docsRoot = source) {
  if (existsSync(target)) {
    if (process.env.DSH_CLI_DOCS_ALREADY_STAGED === '1') return
    throw new Error(`CLI pack docs destination already exists: ${target}`)
  }
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(docsRoot)) {
    if (EXCLUDED.has(entry)) continue
    cpSync(join(docsRoot, entry), join(target, entry), { recursive: true })
  }
}

export function cleanPackDocs(target = destination) {
  rmSync(target, { recursive: true, force: true })
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const action = process.argv[2]
  if (action === 'stage') stagePackDocs()
  else if (action === 'clean') cleanPackDocs()
  else throw new Error('usage: pack-docs.mjs <stage|clean>')
}
