/** Render historical format references from complete, validated in-tree schemas. */

import { readFileSync } from 'node:fs'
import { basename, join, posix } from 'node:path'
import { renderPersistenceDocument, type PersistenceArtifact } from './persistence-artifacts.ts'
import type { PersistenceFormatEntry, PersistenceFormats } from './persistence-formats.ts'
import { renderPersistenceSchemaDefinitions, renderPersistenceSchemaIndex } from './render-persistence-schema.ts'

function replaceRegion(source: string, name: string, content: string, path: string): string {
  const start = `<!-- persistence-format-${name}:start -->`
  const end = `<!-- persistence-format-${name}:end -->`
  const opening = source.indexOf(start)
  const closing = source.indexOf(end)
  if (opening < 0 || closing < opening || source.indexOf(start, opening + start.length) >= 0
    || source.indexOf(end, closing + end.length) >= 0) throw new Error(`${path}: expected one ${name} factual block`)
  return source.slice(0, opening + start.length) + '\n\n' + content.trim() + '\n\n' + source.slice(closing)
}

function historicalSchema(entry: PersistenceFormatEntry): string {
  const schema = basename(entry.schemaPath)
  const introduction = `[完整机器目录](${schema})包含 ${entry.inventory.roots.length} 个根类型和 ${entry.inventory.types.length} 种可达类型。摘要包含所有引用字段；源码名称和路径描述所选的历史源码树。`
  return [
    '<a id="schema"></a>',
    '## 完整 schema',
    '',
    introduction,
    '',
    renderPersistenceSchemaIndex(entry.inventory, [], 3),
    '<details>',
    '<summary>完整解析类型</summary>',
    '',
    renderPersistenceSchemaDefinitions(entry.inventory, () => undefined, 3),
    '</details>',
  ].join('\n')
}

function formatIndex(formats: PersistenceFormats): string {
  const path = (target: string): string => posix.relative('docs/persistence-changes/historical-formats', target)
  return [
    '| 格式 | 来源 | 参考文档 | 机器 schema | 根类型 / 类型 |',
    '|---|---|---|---|---|',
    ...formats.entries.map((entry) => {
      const source = entry.source === undefined ? '当前工作树'
        : 'tag' in entry.source ? `\`${entry.source.tag}\`` : `PR #${entry.source.pullRequest}`
      const label = entry.version === formats.currentVersion ? '当前目录' : `V${entry.version}`
      return `| ${entry.version} | ${source} | [${label}](${path(entry.document)}) | [JSON](${path(entry.schemaPath)}) | ${entry.inventory.roots.length} / ${entry.inventory.types.length} |`
    }),
  ].join('\n')
}

/**
 * Refresh bounded schema regions and the format index, preserving authored evidence.
 * @param root - repository containing canonical Chinese documents and factual markers.
 * @param formats - complete validated versions through the current writer.
 * @returns generated document updates without modifying files.
 */
export function persistenceFormatFactArtifacts(root: string, formats: PersistenceFormats): PersistenceArtifact[] {
  const artifacts: PersistenceArtifact[] = []
  for (const entry of formats.entries.filter(entry => entry.version < formats.currentVersion)) {
    const content = replaceRegion(readFileSync(join(root, entry.document), 'utf8'), 'schema', historicalSchema(entry), entry.document)
    artifacts.push(renderPersistenceDocument(entry.document, content))
  }
  const index = 'docs/persistence-changes/historical-formats/README.md'
  const content = replaceRegion(readFileSync(join(root, index), 'utf8'), 'index', formatIndex(formats), index)
  artifacts.push(renderPersistenceDocument(index, content))
  return artifacts
}
