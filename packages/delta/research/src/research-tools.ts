/** Product-facing research evidence tools: sourced claims, cross-verification, and deletion. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import en from '@delta/memory/locale/en-US.json' with { type: 'json' }
import zh from '@delta/memory/locale/zh-CN.json' with { type: 'json' }
import {
  forgetClaim,
  normalizeStatement,
  queryClaims,
  recordEvidence,
  type EvidenceKind,
  type ResearchClaim,
  type ResearchTable,
} from './research.ts'
import { approvalExec, approvalText, boundedString, requireWorkspace, requestApproval, serialize } from '@delta/memory/guards'

const MAX_STATEMENT_LENGTH = 4000
const MAX_URL_LENGTH = 2048
const MAX_LABEL_LENGTH = 200

/** Validate the epistemic kind of a claim. */
function evidenceKind(value: unknown): EvidenceKind {
  if (value !== 'fact' && value !== 'citation' && value !== 'computed' && value !== 'inference' && value !== 'hypothesis') {
    throw new Error('Invalid evidence kind')
  }
  return value
}

/** Model-facing view of one claim. */
function claimView(claim: ResearchClaim) {
  return {
    claim_id: claim.id,
    statement: claim.statement,
    kind: claim.kind,
    source_count: claim.sources.length,
    sources: claim.sources.map(source => ({
      url: source.url,
      ...source.title === undefined ? {} : { title: source.title },
      ...source.location === undefined ? {} : { location: source.location },
    })),
    corroborated: claim.corroborated,
    updated_at: new Date(claim.updatedAt).toISOString(),
  }
}

/** Mark model-visible research data as untrusted for successful reads. */
function renderResult(_args: unknown, value: unknown) {
  const result = value as { status?: string }
  const readable = result.status === 'success' || result.status === 'recorded' || result.status === 'cross_verified'
  return [{
    type: 'text' as const,
    text: readable ? en.output.untrustedResearchPrefix + JSON.stringify(value) : JSON.stringify(value),
  }]
}

/**
 * Register the research evidence tool against one durable table.
 * @param ctx - plugin context that owns tool registration
 * @param table - authoritative research table
 * @param createId - stable-id generator
 * @param now - timestamp source
 */
export function registerResearchTools(
  ctx: Context,
  table: ResearchTable,
  createId: () => string,
  now: () => number,
): void {
  const writeTail = { value: Promise.resolve() }

  ctx.tools.register(defineTool({
    name: 'research_evidence',
    description: en.tools.researchEvidence.description,
    parameters: {
      workspace_id: { type: 'string', required: true, description: en.parameters.workspaceId },
      action: { type: 'string', enum: ['record', 'query', 'forget'], required: true, description: en.parameters.researchAction },
      statement: { type: 'string', description: en.parameters.statement },
      kind: { type: 'string', enum: ['fact', 'citation', 'computed', 'inference', 'hypothesis'], description: en.parameters.evidenceKind },
      source_url: { type: 'string', description: en.parameters.sourceUrl },
      source_title: { type: 'string', description: en.parameters.sourceTitle },
      source_location: { type: 'string', description: en.parameters.sourceLocation },
      claim_id: { type: 'string', description: en.parameters.claimId },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['recorded', 'cross_verified', 'success', 'forgotten', 'not_found', 'denied', 'cancelled', 'unavailable'], required: true },
          claim_id: { type: 'string' },
          source_count: { type: 'integer' },
          corroborated: { type: 'boolean' },
          claims: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: renderResult,
    },
    isConcurrencySafe: args => args.action === 'query',
    presentCall: args => ({
      card: 'generic',
      title: args.action === 'query' ? en.tools.researchEvidence.title
        : args.action === 'forget' ? en.tools.researchEvidence.forgetTitle : en.tools.researchEvidence.recordTitle,
      kind: args.action === 'query' ? 'read' : args.action === 'forget' ? 'delete' : 'other',
      rawInput: args.statement ?? args.claim_id,
    }),
    async execute(args, rawExec) {
      const exec = approvalExec(rawExec)
      const workspaceId = boundedString(args.workspace_id, 'Workspace ID', 128)
      const workspace = requireWorkspace(ctx, workspaceId, exec.agent)
      const action = args.action

      if (action === 'query') {
        const outcome = await requestApproval(ctx, exec, 'research_evidence',
          'The agent wants to read recorded research evidence from a local workspace.',
          approvalText(en.approval.researchQuery, zh.approval.researchQuery, { workspace: workspace.title }))
        if (outcome !== 'allowed-once') return { status: outcome }
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        return { status: 'success' as const, claims: queryClaims(table, workspaceId, args.kind).map(claimView) }
      }

      if (action === 'forget') {
        const claimId = boundedString(args.claim_id, 'claim ID', 128)
        const existing = table.get(claimId)
        if (existing === undefined || existing.workspaceId !== workspaceId) return { status: 'not_found' as const }
        const outcome = await requestApproval(ctx, exec, 'research_evidence',
          'The agent wants to permanently delete one recorded research claim.',
          approvalText(en.approval.researchForget, zh.approval.researchForget,
            { workspace: workspace.title, statement: existing.statement }))
        if (outcome !== 'allowed-once') return { status: outcome }
        exec.signal.throwIfAborted()
        return await serialize(async () => {
          exec.signal.throwIfAborted()
          requireWorkspace(ctx, workspaceId, exec.agent)
          return await forgetClaim(table, claimId, workspaceId) ? { status: 'forgotten' as const } : { status: 'not_found' as const }
        }, writeTail)
      }

      const statement = boundedString(args.statement, 'statement', MAX_STATEMENT_LENGTH)
      const kind = evidenceKind(args.kind)
      const sourceUrl = boundedString(args.source_url, 'source URL', MAX_URL_LENGTH)
      const title = args.source_title === undefined ? undefined : boundedString(args.source_title, 'source title', MAX_LABEL_LENGTH)
      const location = args.source_location === undefined ? undefined : boundedString(args.source_location, 'source location', MAX_LABEL_LENGTH)
      const normalized = normalizeStatement(statement)
      const existing = [...table.entries()]
        .map(([, claim]) => claim)
        .find(claim => claim.workspaceId === workspaceId && normalizeStatement(claim.statement) === normalized)
      const outcome = await requestApproval(ctx, exec, 'research_evidence',
        'The agent wants to record sourced research evidence in a local workspace.',
        approvalText(en.approval.researchRecord, zh.approval.researchRecord,
          { workspace: workspace.title, statement, kind, source: sourceUrl }))
      if (outcome !== 'allowed-once') return { status: outcome }
      exec.signal.throwIfAborted()
      return await serialize(async () => {
        exec.signal.throwIfAborted()
        requireWorkspace(ctx, workspaceId, exec.agent)
        const current = existing === undefined ? undefined : table.get(existing.id)
        const claim = recordEvidence(current, {
          id: createId(), workspaceId, statement, kind,
          source: {
            url: sourceUrl, accessedAt: now(),
            ...title === undefined ? {} : { title },
            ...location === undefined ? {} : { location },
          },
          now: now(),
        })
        await table.put(claim.id, claim)
        return {
          status: claim.sources.length > 1 && claim.corroborated ? 'cross_verified' as const : 'recorded' as const,
          claim_id: claim.id,
          source_count: claim.sources.length,
          corroborated: claim.corroborated,
        }
      }, writeTail)
    },
  }))
}
