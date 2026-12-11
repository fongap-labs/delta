/** Session commands whose activation policy is explicit at each Remote method. */

import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { continuationProjectionDefinition, type ContinuationState } from './continuation.ts'

import { modelAvailable } from './catalog.ts'
import { createHash, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent, ModelSelection as AgentModelSelection } from '@deepseek-ai/dsh-agent'
import { AttachmentError } from '@deepseek-ai/dsh-attachment'
import type {
  AttachmentAdmissionPart,
} from '@deepseek-ai/dsh-attachment'
import type { FileUploadReceiptId, StagedAttachment } from '@deepseek-ai/dsh-client-file-upload/types'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import {
  type ReasoningEffortId, createUserMessage, freezeMessage,
} from '@deepseek-ai/dsh-llm'
import type { MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'
import { deriveEventMessage, foldSurface, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type {
  Session, SessionEvent, SessionHeader, SessionId, SessionMessageProjection, UserMessage,
} from '@deepseek-ai/dsh-session'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import { SessionTitleInvalidError } from '@deepseek-ai/dsh-session-title'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
  ApiSessionPresetConflict,
  ApiSessionSideChatConflict,
  ApiSessionSubagentOwnership,
  apiSessionSubagentOwnershipError,
  hasApiSessionSubagentOwner,
  type ApiSessionCreated,
} from './agent.ts'
import type {
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionCreateRequest,
  SessionCreateValue,
  SessionForkRequest,
  SessionForkValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
  SessionRequestId,
  ContextAnchor,
  SessionSideChatCreateRequest,
  SessionSideChatCreateValue,
  SessionSideChatContextUpdateRequest,
  SessionSideChatContextUpdateValue,
  SessionSideChatPromoteRequest,
  SessionSideChatPromoteValue,
  SideChatReturnRequest,
  SideChatContextMode,
  SideChatContextMessage,
  SideChatContextSnapshot,
  SideChatRelation,
} from './types.ts'

type PromptContentCandidate =
  | SessionPromptRequest['content'][number]
  | Extract<SessionUpdateQueueRequest['action'], { readonly kind: 'edit' }>['content'][number]

/**
 * Whether prompt content carries non-whitespace text or an attachment.
 * @param content - submitted or edited prompt parts.
 * @returns whether any part supplies ordinary prompt content.
 */
export function hasPromptContent(content: readonly PromptContentCandidate[]): boolean {
  return content.some(part => part.type !== 'text' || part.text.trim().length > 0)
}

function textBlocks(content: readonly unknown[]): string {
  return content.flatMap((block) => {
    if (typeof block !== 'object' || block === null || !('text' in block)) return []
    const text = (block as { readonly text?: unknown }).text
    return typeof text === 'string' ? [text] : []
  }).join('')
}

const SIDE_CHAT_CONTEXT_BUDGET_BYTES = 16_384
const SIDE_CHAT_CONTEXT_MESSAGE_LIMIT = 64

function sideChatRequestFingerprint(request: SessionSideChatCreateRequest): string {
  const anchor = request.sourceAnchor
  return createHash('sha256').update(JSON.stringify({
    sideChatId: request.sideChatId,
    parentSessionId: request.parentSessionId,
    contextMode: request.contextMode ?? 'full-branch',
    sourceAnchor: anchor === undefined ? null : {
      ...(anchor.sourceMessageId === undefined ? {} : { sourceMessageId: anchor.sourceMessageId }),
      sourceEventSeq: anchor.sourceEventSeq,
      ...(anchor.stream === undefined ? {} : { stream: { turn: anchor.stream.turn, step: anchor.stream.step } }),
      selectedText: anchor.selectedText,
      startOffset: anchor.startOffset,
      endOffset: anchor.endOffset,
    },
  })).digest('hex')
}

function contextMessagesAt(
  events: readonly SessionEvent[],
  throughSeq: number,
  projections: readonly SessionMessageProjection[],
): SideChatContextMessage[] {
  const prefix = events.slice(0, throughSeq + 1)
  if (prefix.length === 0) return []
  const surface = foldSurface(prefix, projections)
  return surface.nodes.flatMap((seq): SideChatContextMessage[] => {
    const event = prefix[seq]
    if (event === undefined) return []
    const message = deriveEventMessage(event, surface.projectedMessages)
    if (message === null || (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'tool')) return []
    const text = textBlocks(message.content).trim()
    if (text === '') return []
    return [{ sourceEventSeq: seq, role: message.role, text }]
  })
}

function fitSideChatContext(messages: readonly SideChatContextMessage[]): {
  readonly messages: SideChatContextMessage[]
  readonly truncated: boolean
} {
  const retained: SideChatContextMessage[] = []
  let remaining = SIDE_CHAT_CONTEXT_BUDGET_BYTES
  let truncated = messages.length > SIDE_CHAT_CONTEXT_MESSAGE_LIMIT
  for (const message of [...messages].reverse().slice(0, SIDE_CHAT_CONTEXT_MESSAGE_LIMIT)) {
    const envelopeBytes = Buffer.byteLength(JSON.stringify({
      sourceEventSeq: message.sourceEventSeq,
      role: message.role,
      text: '',
    }))
    const textBudget = remaining - envelopeBytes
    if (textBudget <= 0) {
      truncated = true
      break
    }
    const textBytes = Buffer.byteLength(message.text)
    if (textBytes <= textBudget) {
      retained.push(message)
      remaining -= envelopeBytes + textBytes
      continue
    }
    let prefix = ''
    let used = 0
    for (const character of message.text) {
      const bytes = Buffer.byteLength(character)
      if (used + bytes > textBudget) break
      prefix += character
      used += bytes
    }
    if (prefix !== '') retained.push({ ...message, text: prefix })
    truncated = true
    break
  }
  return { messages: retained.reverse(), truncated }
}

/**
 * Resolve the omitted-`atSeq` default to the latest completed-turn prefix,
 * including standalone events before the next turn begins.
 */
function latestCompletedPrefixBoundary(events: readonly SessionEvent[]): SessionSeq | undefined {
  const lastTurnEnd = events.findLast(event => event.type === 'turn/end')
  if (lastTurnEnd === undefined) return undefined
  let boundary = lastTurnEnd.seq
  for (const next of events.slice(boundary + 1)) {
    if (next.type === 'turn/start' || (next.type === 'user/message' && next.surfaceOp === 'append')
      || next.type === 'agent/inbox/spliced') break
    boundary = next.seq
  }
  return boundary
}

/** Implements Session business commands delegated by the Session Controller Remote service. */
export class SessionCommandController {
  /** First-insertion facts cached per exact Session; the log remains the recovery source. */
  private readonly promptReceipts = new WeakMap<Session, {
    offset: SessionLogOffset
    messages: Set<MessageId>
    requests: Set<SessionRequestId>
  }>()

  private readonly sideChatCreates = new Map<string, {
    readonly fingerprint: string
    readonly promise: Promise<SessionSideChatCreateValue>
  }>()

  /**
   * Validate a result-return claim against the durable source relation.
   * @param targetSessionId - the parent Session the result is returned to.
   * @param request - Side Chat identity, action, and request id.
   */
  async validateSideChatReturn(targetSessionId: SessionId, request: SideChatReturnRequest): Promise<void> {
    if (!this.ctx.remoteAccess.allows({ kind: 'session', id: targetSessionId })
      || !this.ctx.remoteAccess.allows({ kind: 'session', id: request.sideChatSessionId })) {
      throw new RemoteError('session/not-found', `session "${targetSessionId}" not found`, {
        sessionId: targetSessionId,
      })
    }
    const source = await this.observeSideChatSource(request.sideChatSessionId)
    const relation = this.sideChatRelation(source.events, request.sideChatSessionId)
    if (relation.id !== request.sideChatId || relation.parentSessionId !== targetSessionId) {
      throw new RemoteError('session/side-chat-return-invalid', 'Side Chat result target does not match its recorded parent', {
        sessionId: targetSessionId,
      })
    }
  }

  /**
   * Replace the context snapshot after an explicit mode change.
   * @param request - Side Chat identity and replacement context mode.
   * @returns the Host acknowledgement.
   */
  async updateSideChatContext(
    request: SessionSideChatContextUpdateRequest,
  ): Promise<SessionSideChatContextUpdateValue> {
    if (!['local-reference', 'related-discussion', 'full-branch', 'independent'].includes(request.contextMode)) {
      throw new RemoteError('gateway/bad-request', 'Side Chat context mode is invalid', {})
    }
    const observedSideChat = await this.observeSideChatSource(request.sessionId)
    const current = this.sideChatRelation(observedSideChat.events, request.sessionId)
    if (!this.ctx.remoteAccess.allows({ kind: 'session', id: current.parentSessionId })) {
      throw new RemoteError('session/not-found', `session "${current.parentSessionId}" not found`, {
        sessionId: current.parentSessionId,
      })
    }
    if (current.contextMode === request.contextMode) return { updated: true }
    const source = await this.observeSideChatSource(current.parentSessionId)
    const updatedAt = Date.now()
    const relation: SideChatRelation = {
      ...current,
      contextMode: request.contextMode,
      contextSnapshot: this.sideChatContextSnapshot(
        current.parentSessionId,
        source.events,
        current.sourceAnchor,
        request.contextMode,
      ),
      updatedAt,
    }
    const agent = await this.resolveAgent(request.sessionId)
    agent.session.append('side-chat/context-mode-changed', { relation })
    return { updated: true }
  }

  /**
   * Promote a related Side Chat while retaining its durable parent relationship.
   * @param request - Side Chat identity to promote.
   * @returns the promotion result.
   */
  async promoteSideChat(request: SessionSideChatPromoteRequest): Promise<SessionSideChatPromoteValue> {
    const observed = await this.observeSideChatSource(request.sessionId)
    const relation = this.sideChatRelation(observed.events, request.sessionId)
    if (!this.ctx.remoteAccess.allows({ kind: 'session', id: relation.parentSessionId })) {
      throw new RemoteError('session/not-found', `session "${relation.parentSessionId}" not found`, {
        sessionId: relation.parentSessionId,
      })
    }
    if (relation.promotedAt !== undefined) return { promotedAt: relation.promotedAt }
    const promotedAt = Date.now()
    const agent = await this.resolveAgent(request.sessionId)
    agent.session.append('side-chat/promoted', { promotedAt })
    return { promotedAt }
  }

  private continuation!: ProjectionHandle<ContinuationState>

  /** Register complete-history empty-prompt eligibility. @returns when command admission is ready. */
  async initialize(): Promise<void> {
    this.continuation = await this.ctx.sessionProjections.register(continuationProjectionDefinition)
  }

  /**
   * @param ctx - Host context carrying Agent, model, attachment, title, and Workspace services.
   * @param agents - sole owner of create, resume, and Agent composition.
   * @param defaultCwd - project directory used when create names neither a Workspace nor a cwd.
   */
  constructor(
    private readonly ctx: Context,
    private readonly agents: ApiSessionAgentController,
    private readonly defaultCwd: string,
  ) {}

  /**
   * Create one ordinary Session for a new conversation, reusing the named
   * blank Session while it is an unarchived member of the requested Workspace.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  async create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      throw new RemoteError('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both', {})
    }
    let workspace: Workspace | undefined
    if (request.workspaceId !== undefined) {
      workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
      if (workspace === undefined) {
        throw new RemoteError('workspace/not-found', `workspace "${request.workspaceId}" not found`, {
          workspaceId: request.workspaceId,
        })
      }
    }
    const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd
    let created: ApiSessionCreated
    try {
      created = await this.agents.createSession({
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        cwd,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        reusable: sessionId => !this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
          && (workspace === undefined || workspace.sessionIds.includes(sessionId)),
      })
    } catch (error) {
      this.rejectCreation(error)
    }
    const sessionId = created.agent.id
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(sessionId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${sessionId}" was created but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId, ...(created.agentPreset === undefined ? {} : { agentPreset: created.agentPreset }) }
  }

  /**
   * Create or recover one Side Chat, persisting its source relation before publication.
   * @param request - source Session, Side Chat id, and optional context anchor.
   * @returns the created or recovered Side Chat identity.
   */
  createSideChat(request: SessionSideChatCreateRequest): Promise<SessionSideChatCreateValue> {
    if (!/^[A-Za-z0-9_-]{1,80}$/u.test(request.sideChatId)) {
      throw new RemoteError('gateway/bad-request', 'Side Chat id is invalid', {})
    }
    const fingerprint = sideChatRequestFingerprint(request)
    const pending = this.sideChatCreates.get(request.sideChatId)
    if (pending !== undefined) {
      if (pending.fingerprint === fingerprint) return pending.promise
      throw new RemoteError('session/side-chat-conflict', 'Side Chat id is already used by another request', {
        sessionId: brandString<SessionId>(`side-chat-${request.sideChatId}`),
        sideChatId: request.sideChatId,
      })
    }
    const operation = this.createSideChatOnce(request, fingerprint)
    this.sideChatCreates.set(request.sideChatId, { fingerprint, promise: operation })
    void operation.finally(() => {
      if (this.sideChatCreates.get(request.sideChatId)?.promise === operation) this.sideChatCreates.delete(request.sideChatId)
    }).catch(() => undefined)
    return operation
  }

  private async createSideChatOnce(
    request: SessionSideChatCreateRequest,
    fingerprint: string,
  ): Promise<SessionSideChatCreateValue> {
    if (request.contextMode !== undefined
      && !['local-reference', 'related-discussion', 'full-branch', 'independent'].includes(request.contextMode)) {
      throw new RemoteError('gateway/bad-request', 'Side Chat context mode is invalid', {})
    }
    const source = await this.observeSideChatSource(request.parentSessionId)
    const sourceAnchor = request.sourceAnchor === undefined
      ? undefined
      : this.validateSideChatAnchor(request.parentSessionId, source.events, request.sourceAnchor)
    const contextMode: SideChatContextMode = request.contextMode ?? 'full-branch'
    const createdAt = Date.now()
    const sessionId = brandString<SessionId>(`side-chat-${request.sideChatId}`)
    if (sessionId === request.parentSessionId) {
      throw new RemoteError('gateway/bad-request', 'Side Chat cannot reference itself', {})
    }
    const contextSnapshot = this.sideChatContextSnapshot(
      request.parentSessionId,
      source.events,
      sourceAnchor,
      contextMode,
    )
    const relation: SideChatRelation = {
      id: request.sideChatId,
      sessionId,
      parentSessionId: request.parentSessionId,
      ...(sourceAnchor === undefined ? {} : { sourceAnchor }),
      contextSnapshot,
      contextMode,
      permissionPolicy: 'discussion-only',
      createdAt,
      updatedAt: createdAt,
      status: 'active',
    }
    const workspace = this.ctx.workspaceRegistry.list()
      .find(candidate => candidate.sessionIds.includes(request.parentSessionId))
    const cwd = workspace?.path ?? source.header.cwd
    if (cwd === undefined) {
      throw new RemoteError('session/not-found', `session "${request.parentSessionId}" has no available workspace`, {
        sessionId: request.parentSessionId,
      })
    }
    let created: ApiSessionCreated
    try {
      created = await this.agents.createSideChatSession({ sessionId, cwd, relation, requestFingerprint: fingerprint })
    } catch (error: unknown) {
      if (error instanceof ApiSessionSideChatConflict) {
        throw new RemoteError('session/side-chat-conflict', error.message, {
          sessionId: error.sessionId,
          sideChatId: request.sideChatId,
        }, { cause: error })
      }
      throw error
    }
    return { sideChatId: request.sideChatId, sessionId: created.agent.id }
  }

  private async observeSideChatSource(sessionId: SessionId): Promise<{
    readonly header: SessionHeader
    readonly events: readonly SessionEvent[]
  }> {
    try {
      using observation = await this.ctx.sessionQuery.observeSession(sessionId)
      return { header: observation.header, events: observation.events }
    } catch (error: unknown) {
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
      }
      throw error
    }
  }

  private sideChatRelation(events: readonly SessionEvent[], sessionId: SessionId): SideChatRelation {
    const created = events.find((event): event is SessionEvent<'side-chat/created'> => event.type === 'side-chat/created')
    if (created === undefined || created.data.relation.sessionId !== sessionId) {
      throw new RemoteError('session/side-chat-not-found', 'Session is not a Side Chat', { sessionId })
    }
    const changed = events.findLast((event): event is SessionEvent<'side-chat/context-mode-changed'> =>
      event.type === 'side-chat/context-mode-changed')
    const promoted = events.findLast((event): event is SessionEvent<'side-chat/promoted'> =>
      event.type === 'side-chat/promoted')
    const relation = changed?.data.relation ?? created.data.relation
    return promoted === undefined || relation.promotedAt !== undefined
      ? relation
      : { ...relation, promotedAt: promoted.data.promotedAt }
  }

  private validateSideChatAnchor(
    sourceSessionId: SessionId,
    events: readonly SessionEvent[],
    request: NonNullable<SessionSideChatCreateRequest['sourceAnchor']>,
  ): ContextAnchor {
    if (!Number.isSafeInteger(request.sourceEventSeq) || request.sourceEventSeq < 0
      || !Number.isSafeInteger(request.startOffset) || !Number.isSafeInteger(request.endOffset)
      || request.startOffset < 0 || request.endOffset <= request.startOffset
      || request.endOffset - request.startOffset !== request.selectedText.length
      || request.selectedText.trim() === '' || request.selectedText.length > 32_768) {
      throw new RemoteError('session/source-anchor-invalid', 'selected source range is invalid', { sessionId: sourceSessionId })
    }
    let event: SessionEvent | undefined
    let sourceKind: ContextAnchor['sourceKind']
    if (request.stream !== undefined) {
      if (!Number.isSafeInteger(request.stream.turn) || request.stream.turn < 1
        || !Number.isSafeInteger(request.stream.step) || request.stream.step < 1) {
        throw new RemoteError('session/source-anchor-invalid', 'stream source identity is invalid', { sessionId: sourceSessionId })
      }
      event = events.find(candidate => candidate.type === 'step/start'
        && candidate.data.turn === request.stream?.turn && candidate.data.step === request.stream.step)
      sourceKind = 'stream-snapshot'
    } else {
      event = events.find(candidate => candidate.seq === request.sourceEventSeq)
      sourceKind = event?.type === 'user/message' || event?.type === 'assistant/message'
        ? 'message' : 'event-snapshot'
    }
    if (event === undefined) {
      throw new RemoteError('session/source-anchor-invalid', 'selected source event is no longer available', {
        sessionId: sourceSessionId,
        sourceEventSeq: request.sourceEventSeq,
      })
    }
    const sourceEventSeq = event.seq
    const eventMessageId = event.type === 'user/message' ? event.data.id
      : event.type === 'assistant/message' || event.type === 'tool/result' ? event.data.message.id
        : undefined
    if (request.sourceMessageId !== undefined && eventMessageId !== request.sourceMessageId) {
      throw new RemoteError('session/source-anchor-invalid', 'selected source message identity does not match', {
        sessionId: sourceSessionId,
        sourceEventSeq,
      })
    }
    const sourceContentHash = request.stream === undefined
      ? createHash('sha256').update(JSON.stringify(event.data)).digest('hex')
      : createHash('sha256').update(JSON.stringify({
        sourceEventSeq,
        turn: request.stream.turn,
        step: request.stream.step,
        selectedText: request.selectedText,
      })).digest('hex')
    return {
      sourceSessionId,
      ...(eventMessageId === undefined ? {} : { sourceMessageId: eventMessageId }),
      sourceEventSeq,
      sourceKind,
      sourceContentHash,
      selectedText: request.selectedText,
      startOffset: request.startOffset,
      endOffset: request.endOffset,
      snapshotHash: createHash('sha256').update(JSON.stringify({
        sourceSessionId,
        sourceEventSeq,
        sourceContentHash,
        selectedText: request.selectedText,
        startOffset: request.startOffset,
        endOffset: request.endOffset,
      })).digest('hex'),
      createdAt: Date.now(),
    }
  }

  private sideChatContextSnapshot(
    sourceSessionId: SessionId,
    events: readonly SessionEvent[],
    anchor: ContextAnchor | undefined,
    contextMode: SideChatContextMode,
  ): SideChatContextSnapshot {
    const latestSeq = events.at(-1)?.seq ?? null
    if (contextMode === 'independent') {
      const snapshot = {
        sourceSessionId,
        contextMode,
        capturedThroughSeq: null,
        messages: [],
        truncated: false,
      } satisfies Omit<SideChatContextSnapshot, 'snapshotHash'>
      return { ...snapshot, snapshotHash: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') }
    }
    const throughSeq = contextMode === 'full-branch' && anchor !== undefined
      ? anchor.sourceEventSeq : latestSeq
    const baseMessages = throughSeq === null ? [] : contextMessagesAt(
      events,
      throughSeq,
      this.ctx.sessions.messageProjections,
    )
    let selectedMessages: SideChatContextMessage[]
    if (contextMode === 'local-reference') {
      selectedMessages = anchor === undefined
        ? [] : baseMessages.filter(message => message.sourceEventSeq === anchor.sourceEventSeq)
    } else if (contextMode === 'related-discussion') {
      if (baseMessages.length === 0) {
        selectedMessages = []
      } else {
        const anchorIndex = anchor === undefined ? -1 : baseMessages.findIndex(message => message.sourceEventSeq === anchor.sourceEventSeq)
        const center = anchorIndex < 0 ? baseMessages.length - 1 : anchorIndex
        selectedMessages = baseMessages.slice(Math.max(0, center - 2), Math.min(baseMessages.length, center + 3))
      }
    } else {
      selectedMessages = baseMessages
    }
    if (anchor !== undefined) {
      selectedMessages = [...selectedMessages, {
        sourceEventSeq: anchor.sourceEventSeq,
        role: 'reference',
        text: anchor.selectedText,
      }]
    }
    const fitted = fitSideChatContext(selectedMessages)
    const snapshot = {
      sourceSessionId,
      contextMode,
      capturedThroughSeq: throughSeq,
      messages: fitted.messages,
      truncated: fitted.truncated,
    } satisfies Omit<SideChatContextSnapshot, 'snapshotHash'>
    return { ...snapshot, snapshotHash: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') }
  }

  /**
   * Validate and record one Session model selection; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection recorded for the Session, without waiting for default persistence.
   */
  async selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    const agent = await this.resolveAgent(request.sessionId)
    return this.agents.serializeImageAdmission(agent, async () => {
      try {
        await this.requireModel(request)
        const selected: AgentModelSelection = {
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: brandString<ReasoningEffortId>(request.reasoningEffort) }),
        }
        await this.ctx.llm.resolveCallConfig(selected)
        agent.model.select(selected)
        void this.ctx.agentDefaultModel.saveSelection(selected).catch((error: unknown) => {
          this.ctx.logger.warn(
            `session-controller: model selection changed for the Session but the default was not saved: ${String(error)}`,
          )
        })
        return { selected: { ...selected } }
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError(
          'session/model-unavailable',
          error instanceof Error ? error.message : String(error),
          { provider: request.provider, model: request.model },
        )
      }
    })
  }

  /**
   * Normalize and append a user-owned Session title.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  async rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    const agent = await this.resolveAgent(request.sessionId)
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined) {
      throw new RemoteError('gateway/internal', 'renaming is unavailable: this deployment mounts no session-title service', {})
    }
    try {
      const accepted = titles.rename(agent.session, request.title)
      return { title: accepted.title, seq: accepted.eventSeq }
    } catch (error) {
      if (error instanceof SessionTitleInvalidError) {
        throw new RemoteError('session/title-invalid', error.message, { sessionId: request.sessionId })
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to rename session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * Create a new ordinary Session from an exact event prefix. An explicit
   * `atSeq` is the inclusive cut; an omitted value selects the latest
   * completed-turn prefix. An open cut receives synthetic fork closers.
   * @param request - source Session and optional exact event boundary.
   * @returns the new Session identity.
   */
  async fork(request: SessionForkRequest): Promise<SessionForkValue> {
    let atSeq: ReturnType<typeof SessionSeq> | undefined
    try {
      atSeq = request.atSeq === undefined ? undefined : SessionSeq(request.atSeq)
    } catch {
      throw new RemoteError('gateway/bad-request', 'atSeq must be a non-negative safe integer', {})
    }
    let observed: SessionObservation
    try {
      observed = await this.ctx.sessionQuery.observeSession(request.sessionId)
    } catch (error) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, {
          sessionId: request.sessionId,
        })
      }
      throw new RemoteError(
        'gateway/internal',
        `fork source unavailable for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    using source = observed
    const boundary = atSeq ?? latestCompletedPrefixBoundary(source.events)
    if (boundary === undefined || source.events[boundary]?.seq !== boundary) {
      throw new RemoteError(
        'session/fork-unavailable',
        request.atSeq === undefined
          ? `session "${request.sessionId}" has no completed turn to fork from`
          : `event ${String(request.atSeq)} does not exist in session "${request.sessionId}" (last seq: ${String(source.events.at(-1)?.seq ?? 'none')})`,
        { sessionId: request.sessionId },
      )
    }
    const seed = buildForkSeed(source.events, boundary)
    const endSeq = SessionLogOffset(Math.min(boundary + 1, source.persistedEventCount ?? boundary + 1))
    let workspace: Workspace | undefined
    try {
      workspace = await this.forkWorkspace(source.header)
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to resolve fork workspace for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    const childId = brandString<SessionId>(`session-${randomUUID()}`)
    const composition = await this.agents.composeAgent(this.agents.presetForObservation(source))
    try {
      const { provider, model } = this.ctx.agentDefaultModel.currentSelection()
      await this.ctx.agents.create({
        sessionId: childId,
        seed,
        parentSource: { sessionId: request.sessionId, endSeq },
        inheritedEventCount: SessionLogOffset(boundary + 1),
        meta: {
          ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
          isSeeded: true,
          ...(composition.agentPreset === undefined
            ? {}
            : { agentPreset: composition.agentPreset }),
        },
        agentOptions: { provider, model },
        setup: composition.setup,
      })
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to fork session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(childId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId: childId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId: childId }
  }

  /**
   * Admit one prompt after Agent and attachment validation; the Remote method
   * has already validated the content and built the durable message source.
   * @param request - Session identity, prompt content, and delivery mode.
   * @param source - caller metadata recorded on the accepted ordinary or retry user message.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  async prompt(request: SessionPromptRequest, source: MessageSource): Promise<SessionPromptValue> {
    const agent = await this.resolveAgent(request.sessionId)
    if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
    if (request.content.length === 0) {
      try {
        return await agent.runMaintenance(() => {
          const inbox = agent.inbox
          if (request.mode !== 'queue' || this.continuation.stateOf(agent.session).ending === null
            || inbox.nextTurn.length > 0 || inbox.nextStep.some(message => message.source.kind === 'user')) {
            throw new RemoteError('session/agent-busy', 'generation continuation is unavailable', { reason: 'NO_CONTINUABLE_FAILURE_OR_PENDING_INPUT' })
          }
          agent.followup(createUserMessage({ content: [], source }))
          return Promise.resolve({ accepted: true as const })
        })
      } catch (error: unknown) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError('session/agent-busy', 'generation continuation was not accepted', { reason: String(error) })
      }
    }
    const admission = resolvePromptFileReceipts(
      request.content,
      receiptId => this.ctx.fileUploads.resolve(agent, receiptId),
    )
    // Encoded images and image upload receipts both make an image prompt.
    const hasImage = admission.content.some(part => part.type === 'image')
    const admit = async (): Promise<SessionPromptValue> => {
      try {
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        if (hasImage) {
          const current = agent.model.current()
          if (current !== undefined) {
            const model = await this.ctx.llm.resolveModelInfo(current.provider, current.model)
            if (model.inputModalities !== undefined && !model.inputModalities.includes('image')) {
              throw new RemoteError(
                'session/attachment-invalid',
                `Model "${current.model}" does not support image input.`,
                { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
              )
            }
          }
        }
        const content = await this.ctx.attachments.admitPromptContent(admission.content)
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        const message: UserMessage = createUserMessage({ content, source })
        if (this.ctx.agents.get(agent.id) !== agent) {
          throw new RemoteError(
            'session/not-found',
            `session "${agent.id}" was disposed during prompt admission`,
            { sessionId: agent.id },
          )
        }
        using binding = this.ctx.fileUploads.bindPrompt(agent, admission.receiptIds, request.requestId)
        if (request.mode === 'steer') agent.steer(message)
        else agent.followup(message)
        binding.commit()
      } catch (error) {
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        if (remoteErrorOf(error) !== undefined) throw error
        if (error instanceof AttachmentError) {
          throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
        }
        throw new RemoteError('session/agent-busy', 'prompt rejected', { reason: String(error) })
      }
      return { accepted: true }
    }
    return hasImage ? this.agents.serializeImageAdmission(agent, admit) : admit()
  }

  /**
   * Check the loaded Session event history for an already accepted prompt retry.
   * @param sessionId - Session whose durable history is read.
   * @param requestId - the client request id to look for.
   * @returns whether the request was already accepted.
   */
  wasPromptAccepted(sessionId: SessionId, requestId: SessionRequestId): boolean {
    const session = this.ctx.sessions.get(sessionId)
    return session !== undefined && this.hasPromptRequest(session, requestId)
  }

  /** Recover first input acceptance, including claimed or removed messages, from unseen log entries. */
  private hasPromptRequest(session: Session, requestId: SessionRequestId): boolean {
    let receipts = this.promptReceipts.get(session)
    if (receipts === undefined) {
      receipts = { offset: SessionLogOffset(0), messages: new Set(), requests: new Set() }
      this.promptReceipts.set(session, receipts)
    }
    if (receipts.offset !== session.seq) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing prompt retry history read, retained for acceptance recovery.
      for (const event of session.snapshotEvents(receipts.offset)) {
        if (event.type !== 'agent/inbox/spliced' && event.type !== 'user/message') continue
        const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : [event.data]
        for (const message of messages) {
          if (receipts.messages.has(message.id)) continue
          receipts.messages.add(message.id)
          // A copied input is not a new request in the child, even if later reinserted there.
          if (event.seq < session.inheritedEventCount) continue
          const source = message.source
          if ((source.kind === 'user' || source.kind === 'retry') && 'rpcId' in source) receipts.requests.add(source.rpcId)
        }
      }
      receipts.offset = session.seq
    }
    return receipts.requests.has(requestId)
  }

  private async requireModel(selection: Pick<AgentModelSelection, 'provider' | 'model'>): Promise<void> {
    if (!await modelAvailable(this.ctx, selection)) {
      throw new RemoteError('session/model-unavailable', 'Select an available model before sending a message.',
        { provider: selection.provider, model: selection.model })
    }
  }

  /**
   * Read one durable image using the supplied reference without consulting Session history.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  async attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    try {
      const stored = await this.ctx.attachments.readImage(request.attachment)
      return {
        attachment: stored.ref,
        data: Buffer.from(stored.data).toString('base64'),
      }
    } catch (error) {
      if (error instanceof AttachmentError) {
        throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/internal', 'Unable to read image attachment.', {})
    }
  }

  /**
   * Mutate one pending Inbox occurrence, restoring an ordinary cold Agent when needed.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  async updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    if (request.action.kind === 'edit') {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
      if (request.action.content.some(block => block.type !== 'text')) {
        throw new RemoteError(
          'session/attachment-invalid',
          'queue edits accept text content only',
          { reason: 'QUEUE_EDIT_NON_TEXT' },
        )
      }
      if (!hasPromptContent(request.action.content)) {
        throw new RemoteError(
          'gateway/bad-request',
          'queue edit content must include non-whitespace text',
          {},
        )
      }
    }
    let agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      const found = await this.agents.resolveAgent(request.sessionId)
      if ('error' in found) {
        if (found.error.code !== 'session/not-found') throw found.error
        throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
      }
      agent = found.agent
    }
    if (hasApiSessionSubagentOwner(agent.session)) {
      const identity = this.ctx.sessionProjections
        .snapshot(agent.session, ['subagent'])
        .values.subagent
      if (identity?.mode !== 'continuable'
        || !agent.session.isOwnSeq(identity.seq)) {
        throw apiSessionSubagentOwnershipError(request.sessionId)
      }
    }
    const nextTurn = agent.inbox.nextTurn.find(message => message.id === request.itemId)
    const nextStep = agent.inbox.nextStep.find(message => message.id === request.itemId)
    const located = nextTurn === undefined
      ? nextStep === undefined ? undefined : { target: 'next-step' as const, message: nextStep }
      : { target: 'next-turn' as const, message: nextTurn }
    if (located === undefined) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    const { target, message } = located
    if (request.action.kind === 'steer' && (target !== 'next-turn' || agent.status !== 'running')) {
      throw new RemoteError('session/steer-unavailable', 'current turn no longer accepts steering', { itemId: request.itemId })
    }
    switch (request.action.kind) {
      case 'edit':
        agent.inbox.replace(request.itemId, freezeMessage<UserMessage>({
          ...message,
          content: [...request.action.content],
        }))
        break
      case 'remove': {
        agent.inbox.remove(request.itemId)
        const source = message.source
        if (source.kind === 'user' && 'rpcId' in source) {
          this.ctx.fileUploads.retirePrompt(agent, source.rpcId)
        }
        break
      }
      case 'steer':
        agent.inbox.remove(request.itemId)
        agent.steer(message)
        break
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        assertNever(request.action, 'queue action')
    }
    return { accepted: true }
  }

  /**
   * Cancel one live ordinary Agent while retaining pending inbox work.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  cancel(request: SessionCancelRequest): SessionCancelValue {
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      throw new RemoteError(
        'session/not-found',
        `session "${request.sessionId}" not found (not attached)`,
        { sessionId: request.sessionId },
      )
    }
    if (hasApiSessionSubagentOwner(agent.session)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    return { accepted: true }
  }

  private async resolveAgent(sessionId: SessionId): Promise<Agent> {
    const found = await this.agents.resolveAgent(sessionId)
    if ('error' in found) throw found.error
    return found.agent
  }

  private rejectCreation(error: unknown): never {
    if (remoteErrorOf(error) !== undefined) throw error
    if (error instanceof ApiSessionPresetConflict) {
      throw new RemoteError('agent-preset/conflict', error.message, {
        sessionId: error.sessionId,
        requestedPreset: error.requestedPreset,
      })
    }
    if (error instanceof ApiSessionCwdConflict) {
      throw new RemoteError('session/conflict', error.message, {
        sessionId: error.sessionId,
        requestedCwd: error.requestedCwd,
        ...(error.existingCwd === undefined ? {} : { existingCwd: error.existingCwd }),
      })
    }
    if (error instanceof ApiSessionSubagentOwnership) {
      throw apiSessionSubagentOwnershipError(error.sessionId)
    }
    throw new RemoteError('gateway/internal', `failed to create session: ${String(error)}`, {})
  }

  private async forkWorkspace(source: SessionHeader): Promise<Workspace | undefined> {
    const workspaces = this.ctx.workspaceRegistry.list()
    const direct = workspaces.find(workspace => workspace.sessionIds.includes(source.id))
    if (direct !== undefined || source.origin !== 'subagent') return direct
    const lineage = await this.ctx.sessionQuery.traceSession(source.id)
    for (const ancestor of lineage.ancestors) {
      const workspace = workspaces.find(candidate => candidate.sessionIds.includes(ancestor.header.id))
      if (workspace !== undefined) return workspace
    }
    return undefined
  }
}

/** Replace each file part with the file or image its staged receipt names. */
function resolvePromptFileReceipts(
  content: SessionPromptRequest['content'],
  staged: (receiptId: FileUploadReceiptId) => StagedAttachment | undefined,
): { readonly content: AttachmentAdmissionPart[]; readonly receiptIds: readonly FileUploadReceiptId[] } {
  const receiptIds = new Set<FileUploadReceiptId>()
  const resolved = content.map((part): AttachmentAdmissionPart => {
    if (part.type !== 'file') return part
    const attachment = staged(part.receiptId)
    if (attachment === undefined) {
      throw new RemoteError(
        'session/attachment-invalid',
        'File was not uploaded for this session.',
        { reason: 'FILE_NOT_STAGED' },
      )
    }
    receiptIds.add(part.receiptId)
    return attachment
  })
  return { content: resolved, receiptIds: [...receiptIds] }
}
