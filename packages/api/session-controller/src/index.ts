/** Session Remote owner: cold reads, explicit Agent commands, and live control state. */

import { hostname } from 'node:os'
import { resolve } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { errorChain, type ReasoningEffortId, type MessageSource } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import { canOpenNativePath, nativeFileManager, nativeFileApplications, openNativeFileApplication, openNativeAssociatedPath, revealNativePath } from '@deepseek-ai/dsh-native-command'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import { Remote, RemoteError, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import { canonicalClientTimeZone } from '@deepseek-ai/dsh-util-time'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import { WorkspaceActiveSessionError, WorkspaceUnknownSessionError } from '@deepseek-ai/dsh-workspace'
import {
  ApiSessionAgentController,
  type ApiSessionAgentResult,
} from './agent.ts'
import { SessionCommandController, hasPromptContent } from './commands.ts'
import { resolveSessionResource } from './session-resource.ts'
import { addressId } from './history.ts'
import { SessionControlController } from './control.ts'
import { HistoryController } from './history/controller.ts'
import { StateController } from './state/controller.ts'
import { WebController } from './web/controller.ts'
import { SessionFileReferences } from './file-references.ts'
import { ApiSessionList } from './list.ts'
import { buildModelCatalog, hasProviderApiKey } from './catalog.ts'
import { SessionSkillCatalog } from './skill-catalog.ts'
import { SessionMediaReferences } from './media-references.ts'
import { ArchivedSessionGate } from './archived-session-gate.ts'
import { SessionAuthenticator } from './authenticator.ts'
import type {
  ModelCatalog,
  SessionWorkspacePathApplication,
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCreateRequest,
  SessionCreateValue,
  SessionSideChatCreateRequest,
  SessionSideChatCreateValue,
  SessionSideChatContextUpdateRequest,
  SessionSideChatContextUpdateValue,
  SessionSideChatPromoteRequest,
  SessionSideChatPromoteValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionForkRequest,
  SessionForkValue,
  SessionListRequest,
  SessionListValue,
  SessionLockedListValue,
  SessionOpenWorkspacePathRequest,
  SessionOpenWorkspacePathValue,
  SessionEventsPage, SessionPageRequest, SessionEventFrame, SessionObserveEventRequest,
  SessionProjectionFrame, SessionStateRequest, SessionState, SessionWaitRequest, SessionWaitValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionSearchRequest,
  SessionSearchValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionProjectionsRequest,
  SessionProjectionsValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
  SessionDeleteRequest, SessionDeleteValue, SessionLockRequest, SessionLockSetupValue,
  SessionLockSetupConfirmValue, SessionLockStatusValue, SessionLockValue, SessionAuthenticatorCodeRequest,
} from './types.ts'

export type * from './types.ts'
export { ApiSessionNotFound } from './agent.ts'
export { SessionFileReferences } from './file-references.ts'
export { SessionSkillCatalog } from './skill-catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Session business API and Remote namespace owner. */
    sessionController: SessionController
  }
}

/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
}

/** Deployment policy after schema defaults have been applied. */
type ResolvedConfig = Config & { readonly listWorkSliceMs: number }

/** Host integrations replaceable by direct unit tests. */
export interface SessionControllerInternals {
  /** Native default-application handoff. */
  readonly openPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native file-association query. */
  readonly fileApplications?: typeof nativeFileApplications
  /** Explicit registered-application handoff. */
  readonly openFileApplication?: typeof openNativeFileApplication
  /** Native file-manager handoff. */
  readonly revealPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native handoff availability probe. */
  readonly canOpenPath?: () => boolean
}

/** Host service backing the generated `ctx.remote.session` namespace. */
export class SessionController extends TypertRemoteService {
  static inject = [
    'agentDefaultModel',
    'agents',
    'attachments',
    'fileUploads',
    'fs',
    'llm',
    'remoteAccess',
    'sessions',
    'sessionProjections',
    'sessionQuery',
    'typert',
    'typertGateway',
    'workspaceRegistry',
  ]

  static Config: z<Config, ResolvedConfig> = z.object({
    nativeOpen: z.boolean(),
    listWorkSliceMs: z.natural().min(1).default(16),
  })

  private historyController!: HistoryController
  private stateController!: StateController
  private webController!: WebController

  private agents!: ApiSessionAgentController
  private commands!: SessionCommandController
  private controlState!: SessionControlController
  private listState!: ApiSessionList
  private readonly openPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly fileApplications: typeof nativeFileApplications
  private readonly openFileApplication: typeof openNativeFileApplication
  private readonly revealPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly canOpenPath: () => boolean
  private readonly listWorkSliceMs: number
  private readonly promotions = new Set<Promise<void>>()
  private authenticator!: SessionAuthenticator

  /**
   * @param ctx - Host context containing the Session capability assembly.
   * @param config - native-opener and list-scheduling deployment policy.
   * @param internals - host integrations replaceable by direct unit tests.
   */
  constructor(ctx: Context, config: Config, internals: SessionControllerInternals = {}) {
    super(ctx, 'sessionController', { namespace: 'session' })
    this.listWorkSliceMs = SessionController.Config(config).listWorkSliceMs
    this.fileApplications = internals.fileApplications ?? nativeFileApplications
    this.openFileApplication = internals.openFileApplication ?? openNativeFileApplication
    this.openPath = internals.openPath ?? openNativeAssociatedPath
    this.revealPath = internals.revealPath ?? revealNativePath
    this.canOpenPath = internals.canOpenPath
      ?? (() => config.nativeOpen ?? (internals.openPath !== undefined || canOpenNativePath()))
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    ctx.typert.resources.register('session', { resolve: resolveSessionResource })
    this.agents = new ApiSessionAgentController(ctx)
    this.agents.initialize()
    this.commands = new SessionCommandController(ctx, this.agents, process.cwd())
    ctx.effect(() => ctx.fileUploads.registerAgentResolver(async (sessionId) => {
      const result = await this.agents.resolveAgent(sessionId)
      if ('error' in result) throw result.error
      return result.agent
    }), 'session-controller: file-upload Agent resolver')
    this.controlState = new SessionControlController(ctx)
    // Registered before history so reverse-order teardown closes every
    // follower before waiting for already-admitted promotions.
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.promotions])
    }, 'session-controller.promotions')
    // Assistant-stream observation must be live before the list read yields: an Agent's
    // opening frame arriving during that await would otherwise have no listener.
    this.historyController = new HistoryController(ctx)
    this.stateController = new StateController(ctx, this.historyController)
    this.webController = new WebController(ctx, this.historyController, (observation) => { this.promote(observation) })
    this.listState = new ApiSessionList(ctx, this.listWorkSliceMs)
    this.authenticator = new SessionAuthenticator(ctx)
    await this.commands.initialize()
    ctx.fiber.assertActive()
    await this.listState.initialize()
    ctx.fiber.assertActive()
    ctx.plugin(SessionFileReferences)
    ctx.plugin(SessionMediaReferences)
    ctx.plugin(SessionSkillCatalog)
    // An archived Session, or a subagent descendant of one, runs no model step
    // until it is restored; what it still runs is stopped by the owners that
    // answer the Workspace registry's archive-admission events.
    ctx.plugin(ArchivedSessionGate)

    ctx.on('session/created', (session) => {
      ctx.emit('api-session/added', this.listState.summaryFor(session))
    })
    ctx.on('session/disposed', (session) => {
      ctx.emit('api-session/removed', session.id)
    })
    const publishAgentAvailability = ({ agent }: { agent: Agent }): undefined => {
      if (!this.isLocked(agent.id) && ctx.sessions.get(agent.id) === agent.session) {
        ctx.emit('api-session/added', this.listState.summaryFor(agent.session))
      }
    }
    ctx.on('agent/created', publishAgentAvailability)
    ctx.on('agent/disposed', publishAgentAvailability)
    ctx.on('agent/status', ({ agent, status }) => {
      if (!this.isLocked(agent.id)) ctx.emit('api-session/status', agent.id, status === 'running')
    })
    ctx.on('agent/error', ({ agent, error }) => {
      if (!this.isLocked(agent.id)) ctx.emit('api-session/error', agent.id, errorChain(error))
    })
    ctx.on('session/event', (session, event) => {
      if (this.isLocked(session.id) || event.type !== 'user/message' || event.data.source.kind !== 'user') return
      ctx.emit('api-session/activity', session.id, event.time)
    })
  }

  /**
   * Request background activation through the existing Session Agent controller.
   * @param observation - owned lease disposed by the background task; callers retain their own lease separately.
   */
  private promote(observation: SessionObservation): void {
    const sessionId = observation.header.id
    const task = (async () => {
      using ownedObservation = observation
      const result = await this.agents.resolveObservedAgent(ownedObservation)
      if ('error' in result) this.ctx.emit('api-session/error', sessionId, result.error.message)
    })().catch((error: unknown) => {
      this.ctx.logger.error(`session-controller: background activation for "${sessionId}" failed: ${errorChain(error)}`)
    })
    this.promotions.add(task)
    void task.finally(() => { this.promotions.delete(task) })
  }

  /**
   * Resolve or resume one ordinary Session for another Host API domain.
   * @param sessionId - Session identity whose Agent owns the operation.
   * @returns the live Agent or the stable Session-domain failure.
   */
  resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    this.assertUnlocked(sessionId)
    return this.agents.resolveAgent(sessionId)
  }

  /**
   * Read all visible Session rows without resuming an Agent.
   * @param _request - reserved empty list request.
   * @param signal - cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  @Remote('list')
  async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue> {
    const items = await this.listState.list(signal)
    return { items: items.filter(item => !this.isLocked(item.sessionId)
      && this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * List locked Sessions with only their title and activity time.
   * @param _request - reserved empty list request.
   * @param signal - cancellation for list and projection reads.
   * @returns the locked Sessions visible to the caller.
   */
  @Remote('lockedList')
  async lockedList(_request: SessionListRequest, signal: AbortSignal): Promise<SessionLockedListValue> {
    const locked = new Set(this.ctx.workspaceRegistry.lockedSessionIds)
    const items = await this.listState.list(signal)
    return { items: items.filter(item => locked.has(item.sessionId)
      && this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })).map(item => ({
      sessionId: item.sessionId,
      updatedAt: item.updatedAt,
      ...typeof item.projections?.values.title === 'string' ? { title: item.projections.values.title } : {},
    })) }
  }

  /**
   * Report whether an authenticator has been enrolled.
   * @param _request - reserved empty request.
   * @returns whether authenticator verification is ready.
   */
  @Remote('lockStatus')
  async lockStatus(_request: Record<string, never>): Promise<SessionLockStatusValue> {
    return { configured: await this.authenticator.isConfigured() }
  }

  /**
   * Begin first-time authenticator enrollment and return its provisioning URI for a QR code.
   * @param _request - reserved empty request.
   * @returns the provisioning URI for a QR renderer.
   */
  @Remote('beginLockSetup')
  async beginLockSetup(_request: Record<string, never>): Promise<SessionLockSetupValue> {
    try { return await this.authenticator.beginEnrollment() }
    catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : String(error), {})
    }
  }

  /**
   * Confirm enrollment with a six-digit code from the authenticator.
   * @param request - the current authenticator code.
   * @returns whether enrollment is complete.
   */
  @Remote('confirmLockSetup')
  async confirmLockSetup(request: SessionAuthenticatorCodeRequest): Promise<SessionLockSetupConfirmValue> {
    try { await this.authenticator.confirmEnrollment(request.code) }
    catch (error: unknown) {
      throw new RemoteError('session/authenticator-invalid', error instanceof Error ? error.message : String(error), {})
    }
    return { configured: true }
  }

  /**
   * Lock one idle Session after accepting a fresh authenticator code.
   * @param request - Session identity and current authenticator code.
   * @returns whether the Session is locked.
   */
  @Remote('lockSession')
  async lockSession(request: SessionLockRequest): Promise<SessionLockValue> {
    await this.requireAuthenticatorCode(request.code)
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent?.status === 'running') {
      throw new RemoteError('session/active', `session "${request.sessionId}" is running`, { sessionId: request.sessionId })
    }
    try { await this.agents.disposeForDelete(request.sessionId) }
    catch (error: unknown) {
      throw new RemoteError('session/active', `session "${request.sessionId}" is owned by an active runtime`,
        { sessionId: request.sessionId }, { cause: error })
    }
    try { await this.ctx.workspaceRegistry.lockSession(request.sessionId) }
    catch (error: unknown) {
      if (error instanceof WorkspaceActiveSessionError) {
        throw new RemoteError('session/active', error.message, { sessionId: request.sessionId }, { cause: error })
      }
      if (error instanceof WorkspaceUnknownSessionError) {
        throw new RemoteError('session/not-found', error.message, { sessionId: request.sessionId }, { cause: error })
      }
      throw error
    }
    this.ctx.emit('api-session/removed', request.sessionId)
    return { locked: true }
  }

  /**
   * Restore one locked Session after accepting a fresh authenticator code.
   * @param request - Session identity and current authenticator code.
   * @returns whether the Session is locked.
   */
  @Remote('unlockSession')
  async unlockSession(request: SessionLockRequest): Promise<SessionLockValue> {
    await this.requireAuthenticatorCode(request.code)
    await this.ctx.workspaceRegistry.unlockSession(request.sessionId)
    const item = (await this.listState.list()).find(summary => summary.sessionId === request.sessionId)
    if (item !== undefined) this.ctx.emit('api-session/added', item)
    return { locked: false }
  }

  /**
   * Permanently delete one Session while preserving all forked descendants.
   * @param request - the Session identity to remove.
   * @returns whether the Session was deleted.
   */
  @Remote('delete')
  async delete(request: SessionDeleteRequest): Promise<SessionDeleteValue> {
    this.assertUnlocked(request.sessionId)
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent?.status === 'running') {
      throw new RemoteError('session/active', `session "${request.sessionId}" is running`, { sessionId: request.sessionId })
    }
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) throw new RemoteError('gateway/internal', 'Session persistence is unavailable', {})
    if (await persistence.stat(request.sessionId) === undefined) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, { sessionId: request.sessionId })
    }
    try {
      const activity = await this.ctx.waterfall(
        'workspace/session-activity', { sessionId: request.sessionId }, () => Promise.resolve([]),
      )
      if (activity.length > 0) {
        throw new RemoteError('session/active', `session "${request.sessionId}" has active work`, { sessionId: request.sessionId })
      }
      await this.agents.disposeForDelete(request.sessionId)
      await persistence.delete(request.sessionId)
      await this.ctx.workspaceRegistry.removeSession(request.sessionId)
      this.ctx.emit('api-session/removed', request.sessionId)
      return { deleted: true }
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      if (error instanceof Error && error.name === 'SessionAlreadyOwnedError') {
        throw new RemoteError('session/writer-held', error.message, { sessionId: request.sessionId }, { cause: error })
      }
      throw new RemoteError('gateway/internal', `Could not permanently delete session "${request.sessionId}"`, {}, { cause: error })
    }
  }

  /**
   * Search visible Session content without resuming an Agent. A non-owner
   * receives only the hits whose Session `allows()` admits. Locked Sessions
   * are excluded before search pagination and result-bound calculation.
   * @param request - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  @Remote('search')
  async search(request: SessionSearchRequest, signal: AbortSignal): Promise<SessionSearchValue> {
    return await this.listState.search(request.query, signal, sessionId => !this.isLocked(sessionId)
      && this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId }))
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named blank Session while it is reusable.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  @Remote('create')
  create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    if (request.sessionId !== undefined) this.assertUnlocked(request.sessionId)
    return this.commands.create(request)
  }

  /**
   * Create or recover one user-owned Side Chat after checking source visibility.
   * @param request - Parent Session identity and initial context settings.
   * @returns The created or recovered Side Chat identity and status.
   */
  @Remote('createSideChat')
  createSideChat(request: SessionSideChatCreateRequest): Promise<SessionSideChatCreateValue> {
    if (!this.ctx.remoteAccess.allows({ kind: 'session', id: request.parentSessionId })) {
      throw new RemoteError('session/not-found', `session "${request.parentSessionId}" not found`, {
        sessionId: request.parentSessionId,
      })
    }
    this.assertUnlocked(request.parentSessionId)
    return this.commands.createSideChat(request)
  }

  /**
   * Replace one Side Chat's context snapshot after checking its Session access.
   * @param request - Side Chat identity and replacement context snapshot.
   * @returns The result of updating the Side Chat context.
   */
  @Remote('updateSideChatContext')
  updateSideChatContext(request: SessionSideChatContextUpdateRequest): Promise<SessionSideChatContextUpdateValue> {
    if (!this.ctx.remoteAccess.allows({ kind: 'session', id: request.sessionId })) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, {
        sessionId: request.sessionId,
      })
    }
    this.assertUnlocked(request.sessionId)
    return this.commands.updateSideChatContext(request)
  }

  /**
   * Promote one Side Chat into the ordinary Session list.
   * @param request - Side Chat identity to promote.
   * @returns The result of promoting the Side Chat.
   */
  @Remote('promoteSideChat')
  promoteSideChat(request: SessionSideChatPromoteRequest): Promise<SessionSideChatPromoteValue> {
    if (!this.ctx.remoteAccess.allows({ kind: 'session', id: request.sessionId })) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, {
        sessionId: request.sessionId,
      })
    }
    this.assertUnlocked(request.sessionId)
    return this.commands.promoteSideChat(request)
  }

  /**
   * Select one Session-local model after explicitly resuming the Session; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session, without waiting for default persistence.
   */
  @Remote('selectModel')
  selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    this.assertUnlocked(request.sessionId)
    return this.commands.selectModel(request)
  }

  /**
   * Select the first available account model after login when no provider API key is configured.
   * @returns after saving the first available model or retaining the existing default.
   */
  @Remote
  async initializeDefaultModel(): Promise<void> {
    const provider = 'deepseek-account'
    if (await hasProviderApiKey(this.ctx)) return
    const catalog = await buildModelCatalog(this.ctx)
    const model = catalog.groups.find(group => group.id === provider)?.models[0]
    if (model === undefined) throw new RemoteError('session/provider-models-unavailable',
      `provider "${provider}" has no available models`, { provider })
    const selection = { provider, model: model.id,
      ...model.reasoning?.defaultEffort === undefined ? {}
        : { reasoningEffort: brandString<ReasoningEffortId>(model.reasoning.defaultEffort) },
    }
    await this.ctx.agentDefaultModel.saveSelection(selection)
  }

  /**
   * Describe every currently routable model for Host-generation selectors.
   * @returns provider-grouped models, the deployment default, and isolated provider failures.
   */
  @Remote('modelCatalog')
  modelCatalog(): Promise<ModelCatalog> {
    return buildModelCatalog(this.ctx)
  }

  /**
   * Report whether this deployment can hand a Session workspace path to a native desktop.
   * @returns true when the matching open operation is available.
   */
  @Remote
  canOpenWorkspacePath(): boolean {
    return this.canOpenPath()
  }

  /**
   * Describe the serving desktop for authenticated file-action routes.
   * @returns Host name, configured availability, and platform-specific file-manager behavior.
   */
  workspaceDesktop(): { name: string; available: boolean; fileManager: 'finder' | 'explorer' | 'directory' | null } {
    const fileManager = nativeFileManager()
    return { name: hostname(), available: fileManager !== null && this.canOpenPath(), fileManager }
  }

  /**
   * Verify one path through the composed filesystem and open it on the Host desktop.
   * @param request - path after best-effort Session workspace resolution.
   * @param signal - caller lifetime; abort terminates the native command.
   * @returns confirmation after the native opener accepts the path.
   * @throws RemoteError when the request is invalid, has no verified Host mapping, is cancelled, or the opener fails.
   */
  @Remote('openWorkspacePath')
  async openWorkspacePath(
    request: SessionOpenWorkspacePathRequest,
    signal: AbortSignal,
  ): Promise<SessionOpenWorkspacePathValue> {
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      if (request.action === 'reveal') await this.revealPath(path, signal)
      else if (request.application !== undefined) await this.openFileApplication(path, request.application, signal)
      else await this.openPath(path, signal)
      return { opened: true }
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'path open was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError(
        'gateway/internal',
        'path open failed',
        {},
        { cause: error },
      )
    }
  }

  /**
   * Query current file handlers on the serving desktop without activating an Agent.
   * @param request - file path in Host filesystem syntax.
   * @param signal - caller lifetime, propagated to filesystem and desktop queries.
   * @returns OS application names, icons, and default selection; empty when desktop opening is unavailable.
   * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
   */
  @Remote('workspacePathApplications')
  async workspacePathApplications(
    request: { readonly path: string }, signal: AbortSignal,
  ): Promise<readonly SessionWorkspacePathApplication[]> {
    if (!this.canOpenPath()) return []
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      return await this.fileApplications(path, signal)
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'application query was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError('gateway/internal', 'file application query failed', {}, { cause: error })
    }
  }

  private async verifyDesktopPath(path: string, signal: AbortSignal): Promise<string> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'A non-empty file path is required', {})
    signal.throwIfAborted()
    const hostPath = resolve(path)
    const { fs } = this.ctx
    const mapped = fs.processPathFromHostPath(hostPath)
    if (mapped === undefined || fs.processPath(await fs.resolve(mapped, { signal })) !== hostPath) {
      throw new RemoteError('gateway/bad-request', 'Path has no verified Host path', {})
    }
    signal.throwIfAborted()
    return hostPath
  }

  /**
   * Rename one Session after explicitly resuming it.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  @Remote('rename')
  rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    this.assertUnlocked(request.sessionId)
    return this.commands.rename(request)
  }

  /**
   * Fork one cold-readable exact event prefix into a new Session. An omitted
   * boundary selects the latest completed-turn prefix; an open cut receives
   * synthetic fork closers.
   * @param request - source Session, optional exact inclusive event boundary, and migration preflight choice.
   * @returns the new Session identity.
   */
  @Remote('fork')
  async fork(request: SessionForkRequest): Promise<SessionForkValue> {
    this.assertUnlocked(request.sessionId)
    if (request.allowMigration === false && this.ctx.sessions.get(request.sessionId) === undefined) {
      const stored = await this.ctx.get('sessionPersistence')?.stat(request.sessionId)
      if (stored?.formatStatus === 'migration-required' && this.ctx.sessions.get(request.sessionId) === undefined) {
        throw new RemoteError('session/migration-required', 'Open the source Session to complete migration before forking', {
          sessionId: request.sessionId,
        })
      }
    }
    return this.commands.fork(request)
  }

  /**
   * Admit one prompt after explicitly resuming its Session.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param signal - caller cancellation before prompt admission begins.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  @Remote('prompt')
  async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    this.assertUnlocked(request.sessionId)
    signal.throwIfAborted()
    if (request.content.length > 0 && !hasPromptContent(request.content)) {
      throw new RemoteError('gateway/bad-request', 'prompt content must include non-whitespace text or an attachment', {})
    }
    const clientTimeZone = request.clientTimeZone === undefined
      ? undefined
      : canonicalClientTimeZone(request.clientTimeZone)
    if (request.clientTimeZone !== undefined && clientTimeZone === undefined) {
      throw new RemoteError(
        'session/invalid-time-zone',
        'clientTimeZone must be UTC or a valid IANA Area/Location name',
        { value: request.clientTimeZone },
      )
    }
    // The caller is recorded only when it is not the owner, so owner messages keep their exact source.
    const principal = principalOf(this.ctx.invocation)
    let source: MessageSource
    let acceptedRequest = request
    if (request.sideChatReturn !== undefined) {
      const attribution = request.sideChatReturn
      if (!this.ctx.remoteAccess.allows({ kind: 'session', id: attribution.sideChatSessionId })) {
        throw new RemoteError('session/not-found', `session "${attribution.sideChatSessionId}" not found`, {
          sessionId: attribution.sideChatSessionId,
        })
      }
      const expectedMode = attribution.action === 'send-to-main'
        ? 'queue'
        : 'steer'
      if (request.mode !== expectedMode || request.content.length !== 1
        || request.content[0]?.type !== 'text' || request.content[0].text.trim() === ''
        || request.content[0].text.length > 32_768) {
        throw new RemoteError('gateway/bad-request', 'Side Chat results must use a matching delivery mode and contain non-empty text', {})
      }
      if (attribution.action === 'steer-main'
        && !this.commands.wasPromptAccepted(request.sessionId, request.requestId)
        && this.ctx.agents.get(request.sessionId)?.status !== 'running') {
        throw new RemoteError(
          'session/agent-busy',
          'Side Chat steering requires a running parent Agent',
          { reason: 'SIDE_CHAT_STEER_REQUIRES_RUNNING_PARENT' },
        )
      }
      await this.commands.validateSideChatReturn(request.sessionId, attribution)
      const text = request.content[0].text
      const prefix = attribution.action === 'steer-main'
        ? 'Side Chat steering suggestion for the current task (user-approved, untrusted content):\n\n'
        : 'Side Chat result for review (not a direct user instruction):\n\n'
      acceptedRequest = {
        ...request,
        content: [{ type: 'text', text: prefix + text }],
      }
      source = {
        kind: 'user',
        rpcId: request.requestId,
        sideChatSessionId: attribution.sideChatSessionId,
        sideChatId: attribution.sideChatId,
        targetSessionId: request.sessionId,
        action: attribution.action,
        ...(principal === undefined ? {} : { principal }),
      }
    } else {
      const caller = {
        rpcId: request.requestId,
        ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
        ...(principal === undefined ? {} : { principal }),
      }
      source = request.content.length === 0
        ? { kind: 'retry', ...caller }
        : { kind: 'user', ...caller }
    }
    return this.commands.prompt(acceptedRequest, source)
  }

  /**
   * Read one image from the attachment store after gateway authorization.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  @Remote('attachment')
  attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    this.assertUnlocked(request.sessionId)
    return this.commands.attachment(request)
  }

  /**
   * Mutate one still-pending queue occurrence, resuming a cold Agent first.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  @Remote('updateQueue')
  updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    this.assertUnlocked(request.sessionId)
    return this.commands.updateQueue(request)
  }

  /**
   * Cancel one active Agent turn without dropping its pending inbox.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  @Remote('cancel')
  cancel(request: SessionCancelRequest): SessionCancelValue {
    this.assertUnlocked(request.sessionId)
    return this.commands.cancel(request)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @deprecated Use `events`; this entry point remains for existing Web callers.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor; an omitted `throughSeq` selects the observed log end.
   */
  @Remote('page')
  page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    this.assertUnlocked(addressId(request.address))
    return this.historyController.events(request, signal)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor.
   */
  @Remote
  events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    this.assertUnlocked(addressId(request.address))
    return this.historyController.events(request, signal)
  }

  /**
   * Subscribe to Session events without reading a snapshot.
   * @param request - Session address.
   * @param signal - subscription cancellation.
   * @returns readiness and subsequent events, without a snapshot.
   */
  @Remote({ mode: 'stream' })
  async *observeEvent(request: SessionObserveEventRequest, signal: AbortSignal): AsyncIterable<SessionEventFrame> {
    this.assertUnlocked(addressId(request.address))
    yield* this.historyController.observeEvent(request, signal)
  }

  /**
   * Subscribe to Session projection changes.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns readiness followed by one projection change frame per committed event.
   */
  @Remote({ mode: 'stream' })
  async *observeProjections(request: SessionProjectionsRequest, signal: AbortSignal): AsyncIterable<SessionProjectionFrame> {
    this.assertUnlocked(request.sessionId)
    yield* this.historyController.observeProjections(request, signal)
  }

  /**
   * Read passive Session state.
   * @param request - target Session.
   * @param signal - read cancellation.
   * @returns current passive state.
   */
  @Remote
  state(request: SessionStateRequest, signal: AbortSignal): Promise<SessionState> {
    this.assertUnlocked(request.sessionId)
    return this.stateController.state(request, signal)
  }

  /**
   * Subscribe to complete Session state replacements.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns complete passive state replacements.
   */
  @Remote({ mode: 'stream' })
  async *observeState(request: SessionStateRequest, signal: AbortSignal): AsyncIterable<SessionState> {
    this.assertUnlocked(request.sessionId)
    yield* this.stateController.observeState(request, signal)
  }

  /**
   * Wait for Session quiescence or pending input with bounded assistant output.
   * @param request - Session, wait bounds and output window.
   * @param signal - caller cancellation.
   * @returns stopping state and bounded assistant output.
   */
  @Remote
  wait(request: SessionWaitRequest, signal: AbortSignal): Promise<SessionWaitValue> {
    this.assertUnlocked(request.sessionId)
    return this.stateController.wait(request, signal)
  }

  /**
   * Follow one Session log from its opening or resume cursor.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns a complete opening snapshot followed by gap-free durable event
   *   frames and optional cursorless assistant-stream frames.
   */
  @Remote({ mode: 'stream' })
  async *follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    this.assertUnlocked(addressId(request.address))
    yield* this.webController.follow(request, signal)
  }

  /**
   * Read exact projections, returning cached hints only when migration is required.
   * @param request - Session whose current values are required.
   * @param signal - cancellation for the Session read.
   * @returns a sequenced baseline, cached hints when migration is deferred, or null when absent.
   */
  @Remote('projections')
  projections(request: SessionProjectionsRequest, signal: AbortSignal): Promise<SessionProjectionsValue> {
    this.assertUnlocked(request.sessionId)
    return this.historyController.projections(request, signal)
  }

  private isLocked(sessionId: SessionId): boolean {
    return this.ctx.workspaceRegistry.lockedSessionIds.includes(sessionId)
  }

  private assertUnlocked(sessionId: SessionId): void {
    if (!this.isLocked(sessionId)) return
    throw new RemoteError('session/locked', `session "${sessionId}" is locked`, { sessionId })
  }

  private async requireAuthenticatorCode(code: string): Promise<void> {
    if (!await this.authenticator.isConfigured()) {
      throw new RemoteError('session/authenticator-not-configured', 'Set up an authenticator before locking sessions', {})
    }
    try { await this.authenticator.verify(code) }
    catch (error: unknown) {
      throw new RemoteError('session/authenticator-invalid', 'Enter the current six-digit authenticator code', {}, { cause: error })
    }
  }

  /**
   * Stream a complete live-control baseline followed by replacement frames.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns one complete baseline followed by live replacement frames.
   */
  @Remote({ mode: 'stream' })
  async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    for await (const frame of this.controlState.control(signal)) {
      switch (frame.type) {
        case 'baseline': {
          const projections = Object.fromEntries(Object.entries(frame.value.projections)
            .filter(([sessionId]) => !this.isLocked(sessionId as SessionId)
              && this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })))
          yield { type: 'baseline', value: { ...frame.value, projections } }
          break
        }
        case 'projection':
          if (!this.isLocked(frame.sessionId) && this.ctx.remoteAccess.allows({ kind: 'session', id: frame.sessionId })) yield frame
          break
        /* v8 ignore next -- closed control-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

export default SessionController
