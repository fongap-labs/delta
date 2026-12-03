/**
 * Generate the loadable-plugin package list shipped inside the
 * `dsh-doc` skill from the workspace manifests and the
 * config-catalog classification. `--check` exits 1 when the committed file is stale.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { collectConfigCatalog, type CatalogEntry } from './gen-config-catalog.ts'

const root = resolve(import.meta.dirname, '..')
const OUT = 'packages/preset/agent-preset/skills/dsh-doc/references/packages.md'

interface Row {
  pkg: string
  group: string
  config: boolean
}

function rows(entries: readonly CatalogEntry[]): Row[] {
  const result: Row[] = []
  for (const entry of entries) {
    // Seams are abstract Service Definitions and libraries export no plugin; neither is a Loader row.
    if (entry.kind !== 'config' && entry.kind !== 'no-config') continue
    // Catalog dirs are `packages/<group>/<pkg>`, so the group segment is always present.
    const group = entry.dir.split('/')[1] ?? entry.dir
    result.push({ pkg: entry.pkg, group, config: entry.kind === 'config' })
  }
  return result.sort((left, right) => left.group.localeCompare(right.group) || left.pkg.localeCompare(right.pkg))
}

/**
 * Render the package list as one Markdown document grouped by package group.
 * @param entries - config-catalog entries for every workspace package.
 * @returns the complete file content.
 */
export function render(entries: readonly CatalogEntry[]): string {
  const lines = [
    '# 可加载的 Harness 插件包',
    '',
    '本文件由 `scripts/gen-plugin-packages.ts` 根据 workspace 清单生成，并由 `doc-sync` 中的 `pnpm run verify-plugin-packages` 检查新鲜度；请勿手动编辑。',
    '',
    '以下各包均导出可在组合包 patch 的 Loader 行中使用的 Cordis 插件。“接受配置”表示该行支持 `config` 映射；可用时通过 `cordis_inspect` 的 `Config.listConfigs` 读取已挂载配置的 schema（按 `name` 筛选，再查询 `entry` id），否则查阅包 README。experimental 下的包尚未稳定。',
    '',
  ]
  let group = ''
  for (const row of rows(entries)) {
    if (row.group !== group) {
      if (group !== '') lines.push('')
      group = row.group
      lines.push(`## ${group}`, '', '| 插件包 | 接受配置 |', '|---|---|')
    }
    lines.push(`| \`${row.pkg}\` | ${row.config ? '是' : '否'} |`)
  }
  return `${lines.join('\n')}\n`
}

function main(): void {
  const content = render(collectConfigCatalog())
  if (process.argv.includes('--check')) {
    let committed: string | null
    try {
      committed = readFileSync(resolve(root, OUT), 'utf8')
    } catch {
      // A missing or unreadable file has the same remedy as a stale one: regenerate.
      committed = null
    }
    if (committed === content) {
      console.log(`gen-plugin-packages: ${OUT} is up to date.`)
      process.exit(0)
    }
    console.error(`gen-plugin-packages: ${OUT} is stale. Run \`pnpm run gen-plugin-packages\` and commit ${OUT}.`)
    process.exit(1)
  }
  writeFileSync(resolve(root, OUT), content)
  console.log(`gen-plugin-packages: wrote ${OUT}.`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main()
}
