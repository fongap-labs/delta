// Generated from packages/delta-adapter-dsh/src/web-acp-kernel.mts; do not edit.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { operationHashOf } from '../../delta-core/src/security.mjs';
import { DshAcpAdapter } from './index.mjs';
import { createAcpStreamPair, createInProcessAcpClientFactory } from './in-process-acp-client.mjs';
import { pagePersistedWebHistory } from './web-events.mjs';
function objectOf(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
// These service ports model only the methods of the trusted, locked Cordis host
// consumed here. Check available callables at the dynamic service boundary.
function workspaceRegistryFrom(raw) {
    const value = objectOf(raw);
    if (!value || typeof value.get !== 'function')
        return undefined;
    return value;
}
function workspaceRegistry(ctx) {
    return workspaceRegistryFrom(ctx?.get?.('workspaceRegistry'));
}
function agentRegistry(ctx) {
    const value = objectOf(ctx?.get?.('agents'));
    return typeof value?.get === 'function' ? value : undefined;
}
function agentPresets(ctx) {
    const value = objectOf(ctx?.get?.('agentPresets'));
    return typeof value?.resolve === 'function' ? value : undefined;
}
function sessionPersistence(ctx) {
    const value = objectOf(ctx?.get?.('sessionPersistence'));
    return typeof value?.stat === 'function' ? value : undefined;
}
function currentModel(ctx) {
    const value = objectOf(ctx.get?.('agentDefaultModel'));
    return typeof value?.currentSelection === 'function' ? objectOf(value.currentSelection?.()) : undefined;
}
function errorCode(error) { return objectOf(error)?.code; }
function errorData(error) { return objectOf(error)?.data; }
function validSdk(value) {
    const sdk = objectOf(value);
    const methods = objectOf(sdk?.methods);
    const client = objectOf(methods?.client);
    const agent = objectOf(methods?.agent);
    const c = objectOf(client?.session);
    const a = objectOf(agent?.session);
    return typeof sdk?.client === 'function' && typeof c?.requestPermission === 'string' && typeof c?.update === 'string'
        && typeof agent?.initialize === 'string' && ['new', 'close', 'prompt', 'cancel'].every(name => typeof a?.[name] === 'string');
}
function validPlugin(value) { return typeof objectOf(value)?.apply === 'function'; }
const TERMINAL_STATES = new Set(['idle', 'cancelled', 'failed']);
function codeError(code, message, data) {
    const error = Object.assign(new Error(message), { name: 'RemoteError', code });
    return data === undefined ? error : Object.assign(error, { data });
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
/** Build the optional host capabilities used by the in-process ACP Web kernel. */
export function createWebAcpHost(controller, { scopeTarget } = {}) {
    const ctx = controller?.ctx;
    return {
        defaultCwd: () => process.cwd(),
        workspaceCwd(workspaceId) {
            const registry = workspaceRegistry(ctx);
            const workspace = registry?.get?.(workspaceId);
            if (!workspace)
                throw codeError('workspace/not-found', `workspace "${workspaceId}" not found`, { workspaceId });
            if (typeof registry?.environments?.mainDirectory !== 'function')
                throw new Error('Workspace directory resolution is unavailable');
            return registry.environments.mainDirectory(workspace.defaultEnvironmentId);
        },
        async attachWorkspaceSession(workspaceId, sessionId) {
            const registry = workspaceRegistry(ctx);
            const workspace = registry?.get?.(workspaceId);
            if (!workspace)
                throw codeError('workspace/not-found', `workspace "${workspaceId}" not found`, { workspaceId });
            if (typeof workspace.attachSession !== 'function')
                throw new Error('Workspace attachment is unavailable');
            await workspace.attachSession(sessionId);
        },
        publishSessionError(sessionId, message) {
            ctx?.emit?.('api-session/error', sessionId, message);
        },
        canReuseBlankSession({ sessionId, workspaceId } = {}) {
            const rawRegistry = ctx?.get?.('workspaceRegistry');
            if (rawRegistry === undefined || rawRegistry === null)
                return true;
            const registry = workspaceRegistryFrom(rawRegistry);
            if (!registry)
                return false;
            const archived = Array.isArray(registry.archivedSessionIds) ? registry.archivedSessionIds : [];
            if (archived.includes(sessionId))
                return false;
            if (workspaceId === undefined)
                return true;
            const workspace = registry.get?.(workspaceId);
            return Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(sessionId);
        },
        canReadPersistedHistory(sessionId) {
            const agent = objectOf(agentRegistry(ctx)?.get?.(sessionId));
            const inbox = objectOf(agent?.inbox);
            return agent?.status === 'idle'
                && Array.isArray(inbox?.nextTurn) && inbox.nextTurn.length === 0
                && Array.isArray(inbox?.nextStep) && inbox.nextStep.length === 0;
        },
        async resolveAgentPreset(presetId) {
            const presets = agentPresets(ctx);
            if (presets === undefined || typeof presets.resolve !== 'function')
                return undefined;
            try {
                const id = objectOf(await presets.resolve(presetId))?.id;
                return typeof id === 'string' ? id : undefined;
            }
            catch (error) {
                if (errorCode(error))
                    throw codeError(errorCode(error), errorMessage(error), errorData(error));
                throw error;
            }
        },
        async getPersistedSessionInfo(sessionId) {
            const persistence = sessionPersistence(ctx);
            if (!persistence || typeof persistence.stat !== 'function')
                return undefined;
            try {
                const header = objectOf(objectOf(await persistence.stat(sessionId))?.header);
                if (!header || header.origin === 'subagent')
                    return undefined;
                if (typeof header.cwd !== 'string' || !header.cwd)
                    return undefined;
                return {
                    cwd: header.cwd,
                    ...(typeof header.agentPreset === 'string' ? { agentPreset: header.agentPreset } : {}),
                };
            }
            catch {
                return undefined;
            }
        },
        async presentApproval(request) {
            if (typeof scopeTarget !== 'function' || typeof ctx?.waterfall !== 'function')
                return 'unavailable';
            const agent = agentRegistry(ctx)?.get?.(request?.sessionId);
            if (!agent)
                return 'unavailable';
            // Synthetic UI requests omit callId so the ACP permission decorator delegates to the native Web approval waterfall.
            const uiRequest = {
                agent,
                toolName: typeof request.toolName === 'string' && request.toolName ? request.toolName : 'tool',
                ...(typeof request.reason === 'string' ? { reason: request.reason } : {}),
                ...(typeof request.displayReason === 'string' ? { displayReason: request.displayReason } : {}),
            };
            try {
                const outcome = await ctx.waterfall(scopeTarget(agent, agent), 'approval/request', uiRequest, () => Promise.resolve('unavailable'));
                return typeof outcome === 'string' ? outcome : 'unavailable';
            }
            catch {
                return 'unavailable';
            }
        },
    };
}
/** Resolve the locked DSH runtime modules from an installed runtime root. */
export async function loadInProcessAcpModules(runtimeRoot) {
    if (typeof runtimeRoot !== 'string' || !runtimeRoot)
        throw new TypeError('A locked DSH runtime root is required');
    const runtimeRequire = createRequire(join(resolve(runtimeRoot), 'lib', 'bin.js'));
    const [sdk, plugin, scope] = await Promise.all([
        import(pathToFileURL(runtimeRequire.resolve('@agentclientprotocol/sdk')).href),
        import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/dsh-acp')).href),
        import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/dsh-scope')).href),
    ]);
    if (!validSdk(sdk) || !validPlugin(plugin))
        throw new TypeError('Invalid locked ACP SDK or plugin');
    const scopeTarget = objectOf(scope)?.scopeTarget;
    return { sdk, plugin, scopeTarget: typeof scopeTarget === 'function' ? scopeTarget : undefined };
}
/** Determine the runtime package root used by the active DSH web child process. */
export function resolveWebRuntimeRoot(entry = process.argv[1]) {
    if (typeof entry !== 'string' || !entry)
        return undefined;
    return resolve(dirname(entry), '..');
}
/**
 * In-process ACP kernel for productive Web session operations.
 * Kernel execution methods use standard ACP; read-only UI projections remain host compatibility
 * until their protocol equivalents are implemented.
 */
export class DshWebAcpKernel {
    #acp;
    #host;
    #ownedSessions = new Set();
    #activeRuns = new Map();
    #submissions = new Map();
    #adopting = new Map();
    #eventSink = () => { };
    #productApproval;
    #started = false;
    #stopped = false;
    #stopResult;
    constructor({ acp, host, now = () => Date.now() }) {
        if (!acp || typeof acp.initialize !== 'function' || typeof acp.submitPrompt !== 'function') {
            throw new TypeError('A DSH ACP adapter is required');
        }
        if (!host || typeof host.workspaceCwd !== 'function' || typeof host.attachWorkspaceSession !== 'function') {
            throw new TypeError('A Web ACP host adapter is required');
        }
        this.#acp = acp;
        this.#host = host;
        this.#now = now;
    }
    #now;
    async start() {
        if (this.#stopped)
            throw new Error('Web ACP kernel is stopped');
        if (this.#started)
            return;
        await this.#acp.initialize();
        this.#acp.start(event => this.#onProductEvent(event));
        this.#started = true;
    }
    stop() {
        if (this.#stopResult)
            return this.#stopResult;
        this.#stopped = true;
        this.#started = false;
        this.#activeRuns.clear();
        this.#submissions.clear();
        this.#adopting.clear();
        this.#ownedSessions.clear();
        this.#eventSink = () => { };
        this.#productApproval = undefined;
        this.#stopResult = Promise.resolve().then(() => this.#acp.stop());
        return this.#stopResult;
    }
    setEventSink(sink) {
        this.#eventSink = typeof sink === 'function' ? sink : () => { };
    }
    bindProductApproval({ resolveApproval, verifyGrant } = {}) {
        this.#productApproval = {
            ...(typeof resolveApproval === 'function' ? { resolveApproval } : {}),
            ...(typeof verifyGrant === 'function' ? { verifyGrant } : {}),
        };
    }
    async resolveApproval(request) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        return this.#acp.resolveApproval(request);
    }
    ownsSession(sessionId) {
        return typeof sessionId === 'string' && this.#ownedSessions.has(sessionId);
    }
    async invokeWithAdoption(method, args, fallback) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const sessionId = objectOf(args[0])?.sessionId;
        if (this.ownsSession(sessionId))
            return Reflect.apply(this[method], this, args);
        if (await this.#adoptSession(sessionId))
            return Reflect.apply(this[method], this, args);
        if (typeof fallback !== 'function') {
            throw codeError('session/not-found', `session "${sessionId}" is not owned by the Web ACP kernel`, { sessionId });
        }
        return fallback();
    }
    async historyPage(request, signal, fallback) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const useFallback = () => {
            if (typeof fallback === 'function')
                return fallback();
            throw codeError('session/not-found', 'Persisted Web history is not owned by the ACP kernel');
        };
        const sessionId = request?.address?.sessionId;
        if (request?.address?.kind !== 'session'
            || !this.ownsSession(sessionId)
            || this.#activeRuns.has(sessionId)
            || typeof this.#acp.readWebHistory !== 'function')
            return useFallback();
        let stable = false;
        try {
            stable = typeof this.#host.canReadPersistedHistory === 'function'
                && await this.#host.canReadPersistedHistory?.(sessionId) === true;
        }
        catch { /* the native host remains authoritative when its idle check fails */ }
        if (!stable)
            return useFallback();
        try {
            if (signal?.aborted)
                throw signal.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
            const snapshot = await this.#acp.readWebHistory(sessionId, { signal });
            let hostStableAfterRead = false;
            try {
                hostStableAfterRead = await this.#host.canReadPersistedHistory?.(sessionId) === true;
            }
            catch { /* the native host remains authoritative when the session changes during the read */ }
            const stableAfterRead = this.#started && !this.#stopped
                && this.ownsSession(sessionId)
                && !this.#activeRuns.has(sessionId)
                && hostStableAfterRead;
            if (!stableAfterRead)
                return useFallback();
            const page = pagePersistedWebHistory(request, snapshot?.events, snapshot?.cursor);
            if (page === undefined)
                return useFallback();
            if (signal?.aborted)
                throw signal.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
            return page;
        }
        catch (error) {
            if (signal?.aborted || objectOf(error)?.name === 'AbortError')
                throw error;
            return useFallback();
        }
    }
    async #adoptSession(sessionId) {
        if (typeof sessionId !== 'string' || !sessionId)
            return false;
        if (this.#ownedSessions.has(sessionId))
            return true;
        if (!this.#started || this.#stopped)
            return false;
        const pending = this.#adopting.get(sessionId);
        if (pending)
            return pending;
        const task = (async () => {
            const info = typeof this.#host.getPersistedSessionInfo === 'function'
                ? await this.#host.getPersistedSessionInfo(sessionId)
                : undefined;
            if (!info || typeof this.#acp.resumeSession !== 'function')
                return false;
            try {
                await this.#acp.resumeSession({ sessionId, cwd: info.cwd });
            }
            catch {
                return false;
            }
            this.#ownedSessions.add(sessionId);
            try {
                const history = typeof this.#acp.historyPage === 'function'
                    ? this.#acp.historyPage(sessionId, 0, 10_000)
                    : [];
                for (const event of Array.isArray(history) ? history : []) {
                    try {
                        this.#eventSink(event);
                    }
                    catch { /* hydration is best-effort; later gaps stay rejected */ }
                }
            }
            catch { /* keep the resumed session owned; live events validate normally */ }
            return true;
        })().finally(() => { this.#adopting.delete(sessionId); });
        this.#adopting.set(sessionId, task);
        return task;
    }
    canCreate(request) {
        return Boolean(request && typeof request === 'object' && !Array.isArray(request));
    }
    async createSession(request = {}) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        if (!request || typeof request !== 'object' || Array.isArray(request))
            throw codeError('gateway/bad-request', 'session.create requires an object request');
        if (request.workspaceId !== undefined && request.cwd !== undefined) {
            throw codeError('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both');
        }
        let cwd = request.cwd;
        if (request.workspaceId !== undefined)
            cwd = this.#host.workspaceCwd(request.workspaceId);
        if (cwd === undefined)
            cwd = this.#host.defaultCwd();
        if (typeof cwd !== 'string' || !cwd)
            throw codeError('gateway/bad-request', 'session.create requires a non-empty working directory');
        if (request.sessionId !== undefined && (typeof request.sessionId !== 'string' || !request.sessionId)) {
            throw codeError('gateway/bad-request', 'sessionId must be a non-empty string');
        }
        let agentPreset;
        const requestedPreset = request.agentPreset;
        if (requestedPreset !== undefined) {
            if (typeof requestedPreset !== 'string' || !requestedPreset) {
                throw codeError('gateway/bad-request', 'agentPreset must be a non-empty string');
            }
            agentPreset = requestedPreset;
            if (typeof this.#host.resolveAgentPreset === 'function') {
                agentPreset = await this.#host.resolveAgentPreset(agentPreset);
            }
        }
        const blankReusable = request.sessionId === undefined
            ? true
            : (typeof this.#host.canReuseBlankSession === 'function'
                ? this.#host.canReuseBlankSession({ sessionId: request.sessionId, workspaceId: request.workspaceId }) !== false
                : true);
        const created = await this.#acp.createSession({
            cwd,
            requestId: `web-create:${randomUUID()}`,
            ...(agentPreset === undefined ? {} : { agentPreset }),
            ...(request.sessionId === undefined ? {} : { blankSessionId: request.sessionId, blankReusable }),
        });
        if (!created || typeof created.sessionId !== 'string' || !created.sessionId)
            throw new Error('ACP session creation returned no session identity');
        const sessionId = created.sessionId;
        this.#ownedSessions.add(sessionId);
        if (request.workspaceId !== undefined) {
            try {
                await this.#host.attachWorkspaceSession(request.workspaceId, sessionId);
            }
            catch (error) {
                try {
                    await this.#acp.closeSession(sessionId);
                }
                catch { /* creation already failed */ }
                this.#ownedSessions.delete(sessionId);
                if (errorCode(error))
                    throw error;
                throw codeError('session/workspace-attach-failed', `session "${sessionId}" was created but could not attach to workspace "${request.workspaceId}": ${errorMessage(error)}`, {
                    sessionId,
                    workspaceId: request.workspaceId,
                });
            }
        }
        return { sessionId, ...(agentPreset === undefined ? {} : { agentPreset }) };
    }
    async submitPrompt(request, source) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const sessionId = request?.sessionId;
        if (!this.ownsSession(sessionId))
            throw codeError('session/not-found', `session "${sessionId}" is not owned by the Web ACP kernel`, { sessionId });
        const entry = this.#normalizePrompt(request, source);
        const submissions = this.#submissions.get(sessionId) ?? new Map();
        const previous = submissions.get(entry.requestId);
        if (previous) {
            if (previous.fingerprint !== entry.fingerprint)
                throw new Error('Request ID payload changed; use a new request ID');
            return previous.result;
        }
        const remember = () => {
            submissions.set(entry.requestId, { fingerprint: entry.fingerprint, result: { accepted: true } });
            this.#submissions.set(sessionId, submissions);
        };
        if (this.#activeRuns.has(sessionId)) {
            if (entry.hasImage) {
                throw codeError('session/attachment-invalid', 'Queued image prompts are not supported by the in-process ACP Web kernel', { reason: 'QUEUE_IMAGE_UNSUPPORTED' });
            }
            try {
                await this.#acp.enqueueWebPrompt({
                    sessionId,
                    requestId: entry.requestId,
                    text: entry.text,
                    mode: request.mode === 'steer' ? 'steer' : 'queue',
                    webPrompt: entry.webPrompt,
                });
            }
            catch (error) {
                throw codeError(errorCode(error) ?? 'session/agent-busy', errorMessage(error), errorData(error));
            }
            remember();
            return { accepted: true };
        }
        if (request.mode !== undefined && request.mode !== 'queue') {
            throw codeError('session/steer-unavailable', 'Mid-turn prompt steering is not available on the in-process ACP Web kernel', { sessionId });
        }
        this.#startPrompt(sessionId, entry);
        remember();
        return { accepted: true };
    }
    async updateQueue(request) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const sessionId = request?.sessionId;
        if (!this.ownsSession(sessionId))
            throw codeError('session/not-found', `session "${sessionId}" is not owned by the Web ACP kernel`, { sessionId });
        try {
            return await this.#acp.updateWebQueue({ sessionId, itemId: typeof request.itemId === 'string' ? request.itemId : undefined, action: request.action });
        }
        catch (error) {
            throw codeError(errorCode(error) ?? 'gateway/internal', errorMessage(error), errorData(error));
        }
    }
    async resumeQueue(request) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const sessionId = request?.sessionId;
        if (!this.ownsSession(sessionId))
            throw codeError('session/not-found', `session "${sessionId}" is not owned by the Web ACP kernel`, { sessionId });
        try {
            return await this.#acp.resumeWebQueue({ sessionId });
        }
        catch (error) {
            throw codeError(errorCode(error) ?? 'gateway/internal', errorMessage(error), errorData(error));
        }
    }
    async renameSession(request) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const sessionId = request?.sessionId;
        if (!this.ownsSession(sessionId))
            throw codeError('session/not-found', `session "${sessionId}" is not owned by the Web ACP kernel`, { sessionId });
        try {
            return await this.#acp.renameWebSession({ sessionId, title: typeof request.title === 'string' ? request.title : undefined });
        }
        catch (error) {
            throw codeError(errorCode(error) ?? 'gateway/internal', errorMessage(error), errorData(error));
        }
    }
    async getAttachment(request) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        try {
            return await this.#acp.getWebAttachment({ attachment: request?.attachment });
        }
        catch (error) {
            if (errorCode(error))
                throw error;
            throw codeError('gateway/internal', errorMessage(error), {});
        }
    }
    async cancel(request) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const sessionId = request?.sessionId;
        if (!this.ownsSession(sessionId))
            throw codeError('session/not-found', `session "${sessionId}" is not owned by the Web ACP kernel`, { sessionId });
        const client = this.#acp.acpClient;
        if (typeof client?.cancel !== 'function')
            throw new Error('ACP client cannot send cancellation');
        await client.cancel(sessionId);
        return { accepted: true };
    }
    async selectModel(request) {
        if (!this.#started || this.#stopped)
            throw new Error('Web ACP kernel is not running');
        const sessionId = request?.sessionId;
        if (!this.ownsSession(sessionId))
            throw codeError('session/not-found', `session "${sessionId}" is not owned by the Web ACP kernel`, { sessionId });
        const { provider, model, reasoningEffort } = request;
        if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) {
            throw codeError('session/model-unavailable', 'provider and model are required', { provider, model });
        }
        try {
            let result = await this.#acp.setConfigOption({
                sessionId,
                configId: 'model',
                value: JSON.stringify([provider, model]),
            });
            if (reasoningEffort !== undefined) {
                if (typeof reasoningEffort !== 'string')
                    throw new Error('reasoningEffort must be a string');
                result = await this.#acp.setConfigOption({
                    sessionId,
                    configId: 'reasoning_effort',
                    value: reasoningEffort,
                });
            }
            const options = Array.isArray(result?.configOptions) ? result.configOptions : [];
            let selectedProvider = provider;
            let selectedModel = model;
            const modelOption = objectOf(options.find(option => objectOf(option)?.id === 'model'));
            if (typeof modelOption?.currentValue === 'string') {
                try {
                    const parsed = JSON.parse(modelOption.currentValue);
                    if (Array.isArray(parsed) && parsed.length === 2 && parsed.every((value) => typeof value === 'string')) {
                        ;
                        [selectedProvider, selectedModel] = parsed;
                    }
                }
                catch { /* keep the validated request selection */ }
            }
            const effortOption = objectOf(options.find(option => objectOf(option)?.id === 'reasoning_effort'));
            const selectedEffort = typeof effortOption?.currentValue === 'string' && effortOption.currentValue !== ''
                ? effortOption.currentValue
                : undefined;
            return {
                selected: {
                    provider: selectedProvider,
                    model: selectedModel,
                    ...(selectedEffort === undefined ? {} : { reasoningEffort: selectedEffort }),
                },
            };
        }
        catch (error) {
            throw codeError('session/model-unavailable', errorMessage(error), { provider, model });
        }
    }
    #normalizePrompt(request, source) {
        const sessionId = request.sessionId;
        if (!Array.isArray(request.content))
            throw codeError('gateway/bad-request', 'prompt content must be an array');
        if (request.content.length === 0) {
            throw codeError('session/agent-busy', 'Empty prompts are not supported by the in-process ACP Web kernel', { reason: 'ACP_WEB_RETRY_UNSUPPORTED' });
        }
        const blocks = [];
        const texts = [];
        let hasImage = false;
        for (const value of request.content) {
            const part = objectOf(value);
            if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
                blocks.push({ type: 'text', text: part.text });
                texts.push(part.text);
            }
            else if (part && typeof part === 'object' && part.type === 'image'
                && typeof part.data === 'string' && part.data && typeof part.mediaType === 'string' && part.mediaType) {
                blocks.push({ type: 'image', data: part.data, mimeType: part.mediaType });
                hasImage = true;
            }
            else {
                throw codeError('session/attachment-invalid', 'Only text and image prompts are supported by the in-process ACP Web kernel', { reason: 'ACP_WEB_UNSUPPORTED_PART' });
            }
        }
        const text = texts.join('');
        if (!hasImage && !text.trim())
            throw codeError('gateway/bad-request', 'prompt content must include non-whitespace text or an attachment');
        const requestId = typeof request.requestId === 'string' && request.requestId
            ? request.requestId
            : typeof source?.rpcId === 'string' && source.rpcId
                ? source.rpcId
                : randomUUID();
        const webPrompt = {
            requestId,
            ...(typeof request.clientTimeZone === 'string'
                ? { clientTimeZone: request.clientTimeZone }
                : typeof source?.clientTimeZone === 'string' ? { clientTimeZone: source.clientTimeZone } : {}),
            ...(source?.principal !== undefined && source.principal !== null && typeof source.principal === 'object'
                ? { principal: source.principal }
                : {}),
        };
        return {
            requestId,
            text,
            blocks,
            hasImage,
            webPrompt,
            fingerprint: operationHashOf({ toolName: 'web.prompt', target: sessionId, arguments: { blocks, mode: request.mode ?? 'queue' } }),
        };
    }
    #startPrompt(sessionId, entry) {
        const runId = `web-run:${sessionId}:${entry.requestId}`;
        this.#activeRuns.set(sessionId, { runId, requestId: entry.requestId });
        try {
            this.#acp.submitPrompt({
                sessionId,
                requestId: entry.requestId,
                runId,
                prompt: entry.text,
                blocks: entry.blocks,
                verifyGrant: options => this.#productApproval?.verifyGrant?.(options) === true,
                webPrompt: entry.webPrompt,
            });
        }
        catch (error) {
            const active = this.#activeRuns.get(sessionId);
            if (active?.runId === runId)
                this.#activeRuns.delete(sessionId);
            throw error;
        }
    }
    #onProductEvent(event) {
        if (!this.#started || this.#stopped)
            return;
        let sinkError;
        try {
            this.#eventSink(event);
        }
        catch (error) {
            sinkError = error;
        }
        if (event?.type === 'approval.request') {
            if (sinkError)
                void this.#cancelApproval(event?.payload?.requestId);
            else
                void this.#presentApproval(event);
            return;
        }
        if (!event || event.type !== 'run.state' || (typeof event.payload?.state !== 'string' || !TERMINAL_STATES.has(event.payload.state)))
            return;
        const sessionId = event.sessionId;
        const active = this.#activeRuns.get(sessionId);
        if (!active || (event.runId !== undefined && event.runId !== active.runId))
            return;
        this.#activeRuns.delete(sessionId);
    }
    async #presentApproval(event) {
        const payload = event?.payload ?? {};
        const requestId = typeof payload.requestId === 'string' ? payload.requestId : undefined;
        if (!requestId)
            return;
        const pending = typeof this.#acp.getPendingApproval === 'function' ? this.#acp.getPendingApproval(requestId) : undefined;
        let outcome = 'unavailable';
        if (pending && typeof this.#host.presentApproval === 'function') {
            const remaining = typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt) ? payload.expiresAt - this.#now() : 60_000;
            try {
                outcome = await this.#withTimeout(this.#host.presentApproval({
                    sessionId: event.sessionId,
                    requestId,
                    approvalId: payload.approvalId,
                    toolName: pending.toolName,
                    ...(pending.reason === undefined ? {} : { reason: pending.reason }),
                    ...(pending.displayReason === undefined ? {} : { displayReason: pending.displayReason }),
                }), Math.max(1, remaining));
            }
            catch {
                outcome = 'unavailable';
            }
        }
        const decision = outcome === 'allowed-once' ? 'allow_once'
            : outcome === 'rejected' ? 'deny'
                : 'cancel';
        try {
            if (typeof this.#productApproval?.resolveApproval !== 'function') {
                throw new Error('ProductCore approval resolution is unavailable');
            }
            await this.#productApproval.resolveApproval({ requestId, decision });
        }
        catch {
            await this.#cancelApproval(requestId);
        }
    }
    async #cancelApproval(requestId) {
        if (typeof requestId !== 'string' || !requestId)
            return;
        try {
            await this.#acp.resolveApproval({ requestId, decision: 'cancel' });
        }
        catch { /* the ACP request may already be settled */ }
    }
    #withTimeout(promise, timeoutMs) {
        let timer;
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => resolve('unavailable'), timeoutMs);
            timer.unref?.();
        });
        return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
    }
}
/** Mount the locked ACP plugin in-process and return a standard DshAcpAdapter for it. */
export async function createInProcessWebAcpAdapter({ controller, runtimeRoot, sdk, plugin } = {}) {
    const ctx = controller?.ctx;
    if (!ctx || typeof ctx.get !== 'function')
        throw new TypeError('A Cordis controller context is required');
    const modules = sdk && plugin ? { sdk, plugin } : await loadInProcessAcpModules(runtimeRoot);
    const [clientStream, serverStream] = createAcpStreamPair();
    modules.plugin.apply(ctx, {
        get provider() { return currentModel(ctx)?.provider; },
        get model() { return currentModel(ctx)?.model; },
        webCompatibility: true,
        persistDefaultModel: true,
        stream: serverStream,
    });
    const adapter = new DshAcpAdapter({
        clientFactory: createInProcessAcpClientFactory({ sdk: modules.sdk, stream: clientStream }),
    });
    return { adapter, modules, stream: clientStream, scopeTarget: modules.scopeTarget };
}
