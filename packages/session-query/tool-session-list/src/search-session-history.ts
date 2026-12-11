import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** Hits returned when the caller names no limit. */
export const DEFAULT_HISTORY_SEARCH_LIMIT = 3
/** Largest hit count a caller may request. */
export const MAX_HISTORY_SEARCH_LIMIT = 5
/** Longest snippet kept from one matching event. */
export const MAX_HISTORY_SNIPPET_CHARS = 240

/** Tool arguments for one workspace Session-history search. */
export interface SessionHistorySearchInput {
  readonly workspace_id: string
  readonly query: string
  readonly archived?: boolean
  readonly limit?: number
}

/**
 * Search one workspace's Session history for a literal query.
 * @param ctx - Host context providing the Session query seam.
 * @param input - workspace, query, archived filter, and requested limit.
 * @param signal - cancellation for the underlying query.
 * @returns matching events in descending sequence order.
 */
export async function searchSessionHistory(
  ctx: Context,
  input: SessionHistorySearchInput,
  signal: AbortSignal,
): Promise<Array<{
  session_id: SessionId
  event_seq: number
  event_type: string
  surface: string
  occurred_at: string
  snippet: string
}>> {
  if (typeof input.workspace_id !== 'string' || input.workspace_id.trim().length === 0) {
    throw new ToolArgsError(['workspace_id is required; use list_workspace to find a workspace'])
  }
  if (typeof input.query !== 'string' || input.query.trim().length === 0) {
    throw new ToolArgsError(['query must contain searchable text'])
  }
  const limit = input.limit ?? DEFAULT_HISTORY_SEARCH_LIMIT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_HISTORY_SEARCH_LIMIT) {
    throw new ToolArgsError(['limit must be an integer from 1 to ' + String(MAX_HISTORY_SEARCH_LIMIT)])
  }

  signal.throwIfAborted()

  const workspaceId = WorkspaceId(input.workspace_id)
  const workspace = ctx.workspaceRegistry.get(workspaceId)
  if (workspace === undefined) {
    throw new ToolArgsError([
      'workspace_id ' + JSON.stringify(input.workspace_id) + ' is not registered; use list_workspace to find a workspace',
    ])
  }
  const isArchived = input.archived ?? false
  const archivedIds = new Set(ctx.workspaceRegistry.archivedSessionIds)
  const headers = workspace.getSessionHeaders().filter(header =>
    header.origin !== 'subagent' && archivedIds.has(header.id) === isArchived)
  if (headers.length === 0) return []

  signal.throwIfAborted()
  const result = await ctx.sessionQuery.searchSessions({
    query: input.query,
    sessionFilters: [{ kind: 'id', values: headers.map(header => header.id) }],
    limit,
  }, { signal })
  signal.throwIfAborted()

  const currentWorkspace = ctx.workspaceRegistry.get(workspaceId)
  if (currentWorkspace === undefined) return []
  const currentArchivedIds = new Set(ctx.workspaceRegistry.archivedSessionIds)
  const currentMemberIds = new Set(currentWorkspace.getSessionHeaders()
    .filter(header => header.origin !== 'subagent' && currentArchivedIds.has(header.id) === isArchived)
    .map(header => header.id))

  return result.items
    .filter(hit => currentMemberIds.has(hit.header.id) && hit.bestMatch.sessionId === hit.header.id)
    .slice(0, limit)
    .map(hit => ({
      session_id: hit.header.id,
      event_seq: hit.bestMatch.seq,
      event_type: hit.bestMatch.type,
      surface: hit.bestMatch.surface,
      occurred_at: new Date(hit.bestMatch.time).toISOString(),
      snippet: boundSnippet(hit.bestMatch.snippet),
    }))
}

function boundSnippet(value: string): string {
  const chars = Array.from(value)
  if (chars.length <= MAX_HISTORY_SNIPPET_CHARS) return value
  return chars.slice(0, MAX_HISTORY_SNIPPET_CHARS - 1).join('') + '…'
}
