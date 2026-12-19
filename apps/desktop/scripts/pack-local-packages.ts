/** Stage local-branded DSH packages for unsigned Desktop builds without a publication record. */

import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  readClientBuildRecord,
  repositoryClientBuildEnvironment,
  resolveClientBuildEnvironment,
} from '../../../scripts/client-build-environment.ts'
import { releaseFamily } from '../../../scripts/release/families.ts'
import { packFamilyMembers, parsePackConcurrency } from '../../../scripts/release/pack.ts'

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, concurrency: { type: 'string' } },
    allowPositionals: false,
  })
  if (values.out === undefined) throw new Error('desktop local pack: --out must name the package staging directory')
  const concurrency = parsePackConcurrency(values.concurrency)
  const root = process.cwd()
  const environment = resolveClientBuildEnvironment(repositoryClientBuildEnvironment(root), 'local')
  readClientBuildRecord(root, environment)
  const destination = resolve(root, values.out)
  // The CLI manifest includes docs/, which is generated and ignored in Git.
  // Stage Delta portable guidance and the consolidated upgrade history used by the installed skill.
  const docs = resolve(root, 'apps/cli/docs')
  const portable = resolve(root, 'docs/delta/portable')
  const upgradeHistory = resolve(root, 'docs/upgrade-guide/CHANGELOG.md')
  if (existsSync(docs)) throw new Error('desktop local pack: remove stale generated apps/cli/docs before packing')
  mkdirSync(docs)
  const previousPrepared = process.env.DSH_CLI_DOCS_ALREADY_STAGED
  process.env.DSH_CLI_DOCS_ALREADY_STAGED = '1'
  try {
    mkdirSync(resolve(docs, 'upgrade-guide'))
    copyFileSync(resolve(portable, 'README.md'), resolve(docs, 'README.md'))
    copyFileSync(resolve(portable, 'UPGRADE.md'), resolve(docs, 'UPGRADE.md'))
    copyFileSync(upgradeHistory, resolve(docs, 'upgrade-guide/CHANGELOG.md'))
    const packed = await packFamilyMembers(root, releaseFamily('dsh'), destination, concurrency)
    console.log(`desktop local pack: ${String(packed.length)} tarball(s) in ${destination}`)
  } finally {
    if (previousPrepared === undefined) delete process.env.DSH_CLI_DOCS_ALREADY_STAGED
    else process.env.DSH_CLI_DOCS_ALREADY_STAGED = previousPrepared
    rmSync(docs, { recursive: true, force: true })
  }
}

await main()
