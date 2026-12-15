/** Review helpers for returning an edited Side Chat answer to its main session. */

/** One line of the preview between the answer and the edited return text. */
export interface DiffLine {
  readonly kind: 'kept' | 'added' | 'removed'
  readonly text: string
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
 * Line-level preview of what returning the edited text would change.
 *
 * Lines are compared as a multiset, so a preview lists the lines the main
 * session would gain and lose without pretending to be a minimal edit script.
 *
 * @param original - the Side Chat answer.
 * @param edited - the text the user is about to return.
 * @returns kept, added, and removed lines in stable order; empty when identical.
 */
export function diffPreview(original: string, edited: string): readonly DiffLine[] {
  const originalLines = original.split('\n')
  const editedLines = edited.split('\n')
  const remaining = new Map<string, number>()
  for (const line of originalLines) remaining.set(line, (remaining.get(line) ?? 0) + 1)
  const result: DiffLine[] = []
  for (const line of editedLines) {
    const count = remaining.get(line) ?? 0
    if (count > 0) {
      remaining.set(line, count - 1)
      result.push({ kind: 'kept', text: line })
    } else {
      result.push({ kind: 'added', text: line })
    }
  }
  for (const line of originalLines) {
    const count = remaining.get(line) ?? 0
    if (count > 0) {
      remaining.set(line, count - 1)
      result.push({ kind: 'removed', text: line })
    }
  }
  return result.some(line => line.kind !== 'kept') ? result : []
}
