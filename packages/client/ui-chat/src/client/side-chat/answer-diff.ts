/** Review helpers for returning an edited Side Chat answer to its main session. */

/** One line of the ordered preview between the answer and the edited return text. */
export interface DiffLine {
  readonly kind: 'kept' | 'added' | 'removed'
  readonly text: string
  /** Zero-based line in the edited text for kept and added lines. */
  readonly editedLine?: number
  /** Zero-based line in the original answer for removed lines. */
  readonly originalLine?: number
}

/** Minimal event shape the helpers read; the real Session events satisfy it. */
interface MessageEventLike {
  readonly event: { readonly type: string; readonly data?: unknown }
}

/**
 * Latest assistant answer in a Side Chat's event stream.
 * @param entries - the Side Chat's Session entries in order.
 * @returns joined text blocks of the last assistant message, or an empty string.
 */
export function latestAssistantText(entries: readonly MessageEventLike[]): string {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.event.type !== 'assistant/message') continue
    const data = entry.event.data as { message?: { content?: readonly { type?: string; text?: string }[] } } | undefined
    const content = data?.message?.content ?? []
    return content
      .filter(block => block.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
  }
  return ''
}

/**
 * Ordered line diff using a longest-common-subsequence table.
 * @param original - the Side Chat answer.
 * @param edited - the text the user is about to return.
 * @returns kept, added, and removed lines in document order.
 */
export function lineDiff(original: string, edited: string): readonly DiffLine[] {
  const left = original.split('\n')
  const right = edited.split('\n')
  const table: number[][] = Array.from({ length: left.length + 1 }, () => Array.from({ length: right.length + 1 }, () => 0))
  const common = (row: number, column: number): number => table[row]?.[column] ?? 0
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      const row = table[i]
      if (row === undefined) continue
      row[j] = left[i] === right[j] ? common(i + 1, j + 1) + 1 : Math.max(common(i + 1, j), common(i, j + 1))
    }
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      lines.push({ kind: 'kept', text: right[j] ?? '', editedLine: j })
      i += 1
      j += 1
    } else if (common(i + 1, j) >= common(i, j + 1)) {
      lines.push({ kind: 'removed', text: left[i] ?? '', originalLine: i })
      i += 1
    } else {
      lines.push({ kind: 'added', text: right[j] ?? '', editedLine: j })
      j += 1
    }
  }
  while (i < left.length) {
    lines.push({ kind: 'removed', text: left[i] ?? '', originalLine: i })
    i += 1
  }
  while (j < right.length) {
    lines.push({ kind: 'added', text: right[j] ?? '', editedLine: j })
    j += 1
  }
  return lines
}

/**
 * Apply one per-line decision: drop an added line, or restore a removed one.
 * @param diff - ordered diff the decision was made on.
 * @param edited - current return text.
 * @param index - diff index of the decided line.
 * @returns the updated return text; unchanged for a kept line.
 */
export function applyLineDecision(diff: readonly DiffLine[], edited: string, index: number): string {
  const line = diff[index]
  if (line === undefined || line.kind === 'kept') return edited
  const lines = edited.split('\n')
  if (line.kind === 'added' && line.editedLine !== undefined) {
    lines.splice(line.editedLine, 1)
  } else if (line.kind === 'removed') {
    const anchor = diff.slice(index + 1).find(next => next.editedLine !== undefined)?.editedLine ?? lines.length
    lines.splice(anchor, 0, line.text)
  }
  return lines.join('\n')
}

/**
 * Count the changes a return would carry.
 * @param diff - ordered diff between the answer and the edited text.
 * @returns added and removed line counts.
 */
export function diffSummary(diff: readonly DiffLine[]): { readonly added: number; readonly removed: number } {
  return {
    added: diff.filter(line => line.kind === 'added').length,
    removed: diff.filter(line => line.kind === 'removed').length,
  }
}

/**
 * Rebuild the original answer from a diff.
 * @param diff - ordered diff between the answer and the edited text.
 * @returns the answer text with every edit rejected.
 */
export function originalFromDiff(diff: readonly DiffLine[]): string {
  return diff
    .filter(line => line.kind !== 'added')
    .map(line => line.text)
    .join('\n')
}
