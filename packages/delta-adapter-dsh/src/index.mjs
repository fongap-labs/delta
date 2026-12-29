// Generated from packages/delta-adapter-dsh/src/index.mts; do not edit.
import { AcpRuntimeClient, cancelPermissionOutcome, rejectPermissionOutcome } from '../../delta-runtime/src/index.mjs';
import { operationHashOf } from '../../delta-core/src/security.mjs';
import { CONTRACT_VERSION } from '../../delta-core/src/contract.mjs';
import { createProductEvent } from '../../delta-core/src/events.mjs';
import { mapPersistedHistory } from './history.mjs';
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function record(value) { return isRecord(value) ? value : undefined; }
function resultRecord(value) {
    if (!isRecord(value))
        throw new Error('Invalid ACP response');
    return value;
}
function responseError(value, fallback, fallbackCode) {
    const remote = record(value);
    return Object.assign(new Error(typeof remote?.message === 'string' ? remote.message : fallback), {
        code: remote?.code ?? fallbackCode, data: remote?.data,
    });
}
function isPersistedRecord(value) {
    // Keep unprojected upstream data opaque; the history/projected event validators
    // enforce the individual known fields only when those fields are consumed.
    return isRecord(value) && typeof value.type === 'string' &&
        typeof value.seq === 'number' && Number.isSafeInteger(value.seq) && value.seq >= 0;
}
export const PRODUCT_CONTRACT_VERSION = CONTRACT_VERSION;
export const KERNEL_ID = 'dsh-acp';
export const MAX_PERSISTED_HISTORY_EVENTS = 10_000;
function capability(id, status, reason, limits) {
    return { id, status, ...(reason ? { reason } : {}), ...(limits ? { limits } : {}) };
}
export function buildCapabilities(init, { persistedReplay = false, live = false, steer = false } = {}) {
    const advertised = record(record(init)?.agentCapabilities) ?? {};
    return [
        capability('session.list', record(advertised.sessionCapabilities)?.list ? 'supported' : 'unsupported'),
        capability('session.create', 'supported'),
        capability('session.resume', 'supported', undefined, { cwdRequired: true }),
        capability('session.get', 'supported', undefined, { scope: persistedReplay ? 'persisted inactive sessions plus in-memory since connection' : 'in-memory since connection' }),
        capability('session.history', 'supported', undefined, {
            scope: persistedReplay ? 'persisted committed subset plus in-memory since connection' : 'in-memory committed ACP updates since connection',
            seqSource: persistedReplay ? 'product-projection-order' : 'acp-update-order',
            persistedReplay,
        }),
        capability('session.persistedReplay', persistedReplay ? 'supported' : 'unsupported', persistedReplay ? undefined : 'ACP server does not expose the Delta persisted history extension'),
        capability('session.submit', 'supported', undefined, { onePromptInFlight: true }),
        capability('run.cancel', 'supported'),
        capability('approval.resolve', 'supported', undefined, {
            modes: ['allow_once', 'deny', 'cancel'],
            revocation: false,
        }),
        capability('approval.revoke', 'unsupported', 'ACP exposes one-shot permission decisions only; it has no post-grant revocation method'),
        capability('tool.basic', 'supported', undefined, { presentation: 'generic ACP tool lifecycle' }),
        capability('tool.queueSteer', 'unsupported', 'ACP v1 allows one in-flight prompt'),
        capability('session.queue', 'supported', undefined, {
            scope: 'product-managed in-memory FIFO per session',
            persistence: false,
            maxPending: 16,
            drainedAfter: 'terminal run.state',
        }),
        steer ? capability('session.steer', 'supported', undefined, { textOnly: true, maxPerRun: 16 })
            : capability('session.steer', 'unsupported', 'ACP v1 has no mid-turn steering operation'),
        capability('model.config', 'supported', undefined, { choices: 'opaque provider/model options' }),
        capability('mcp.http', record(advertised.mcpCapabilities)?.http ? 'supported' : 'unsupported'),
        capability('session.liveDelta', live ? 'supported' : 'temporarily-unavailable', live ? undefined :
            'ACP carries only committed semantic updates; raw provider deltas stay off the wire'),
        capability('workspace.terminal', 'unsupported', 'ACP client terminal capability is false'),
        capability('client.fs', 'unsupported', 'ACP client filesystem operations are disabled'),
        capability('plugins.ui', 'unsupported', 'DSH client plugin UI is outside the ACP surface'),
        capability('a2a', 'unsupported', 'no A2A binding in locked runtime'),
        capability('device.pairing', 'unsupported', 'device directory and pairing are excluded'),
    ];
}
function textOf(content) {
    const part = record(content);
    if (typeof part?.text === 'string')
        return part.text;
    if (Array.isArray(content))
        return content.map(textOf).join('');
    return '';
}
const SENSITIVE_CONFIG_KEY = /(?:(?:api|access|private|secret)[-_]?key|token|secret|password|passwd|authorization|credential|cookie)/i;
function sanitizeConfigValue(value, depth = 0) {
    if (depth > 8)
        throw new Error('Config option nesting is too deep');
    if (value === null || typeof value === 'string' || typeof value === 'boolean')
        return value;
    if (typeof value === 'number') {
        if (!Number.isFinite(value))
            throw new Error('Config option contains a non-finite number');
        return value;
    }
    if (Array.isArray(value))
        return value.map(item => sanitizeConfigValue(item, depth + 1));
    if (typeof value === 'object') {
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            if (SENSITIVE_CONFIG_KEY.test(key) || item === undefined)
                continue;
            result[key] = sanitizeConfigValue(item, depth + 1);
        }
        return result;
    }
    throw new Error('Config option contains an unsupported value');
}
function sanitizeConfigOptions(configOptions) {
    if (!Array.isArray(configOptions))
        return undefined;
    return configOptions.map(option => sanitizeConfigValue(option));
}
function sameConfigValue(left, right) {
    if (Object.is(left, right))
        return true;
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && left.length === right.length
            && left.every((item, index) => sameConfigValue(item, right[index]));
    }
    if (!isRecord(left) || !isRecord(right))
        return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length
        && leftKeys.every(key => Object.hasOwn(right, key) && sameConfigValue(left[key], right[key]));
}
function isToolInput(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
}
function throwIfAborted(signal) {
    if (!signal?.aborted)
        return;
    if (signal.reason instanceof Error)
        throw signal.reason;
    throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
}
export class DshAcpAdapter {
    kernelId;
    constructor({ kernelId = KERNEL_ID, now = () => Date.now(), clientFactory, ...clientOptions } = {}) {
        this.kernelId = kernelId;
        this.#now = now;
        this.#acp = typeof clientFactory === 'function'
            ? clientFactory({
                onServerRequest: (method, params) => this.#onServerRequest(method, params),
                onNotification: (method, params) => this.#onNotification(method, params),
            })
            : new AcpRuntimeClient({
                ...clientOptions,
                onServerRequest: (method, params) => this.#onServerRequest(method, params),
                onNotification: (method, params) => this.#onNotification(method, params),
            });
    }
    #acp;
    #now;
    #emit = () => { };
    #capabilities = [];
    #sessions = new Map();
    #loading = new Map();
    #persistedReplay = false;
    #live = false;
    #steer = false;
    #readers = new Set();
    #terminalStates = new Map();
    #pending = new Map();
    #approvalCounter = 0;
    get acpClient() {
        return this.#acp;
    }
    async initialize() {
        const init = await this.#acp.initialize();
        try {
            await this.#acp.request('delta/session/history', {
                sessionId: '__delta_capability_probe__', afterSeq: 0, limit: 1,
            });
            this.#persistedReplay = true;
        }
        catch (error) {
            // -32602 is the extension's unknown-session validation; -32601 means another server lacks it.
            this.#persistedReplay = record(error)?.code === -32602;
        }
        this.#live = false;
        this.#steer = false;
        if (this.#persistedReplay) {
            try {
                const extensions = record(await this.#acp.request('delta/session/live', { version: 1 }));
                this.#live = extensions?.version === 1;
                this.#steer = this.#live && extensions?.steerVersion === 1;
            }
            catch { /* Older history-only bridges do not implement live text. */ }
        }
        this.#capabilities = buildCapabilities(init, { persistedReplay: this.#persistedReplay, live: this.#live, steer: this.#steer });
        return { kernelId: this.kernelId, capabilities: this.#capabilities };
    }
    start(emit) {
        this.#emit = emit;
    }
    async stop() {
        this.#live = false;
        this.#steer = false;
        for (const reader of this.#readers)
            reader.close();
        this.#emit = () => { };
        for (const request of this.#pending.values())
            request.resolve(cancelPermissionOutcome());
        this.#pending.clear();
        return this.#acp.close();
    }
    async closeSession(sessionId) {
        for (const reader of this.#readers)
            if (reader.sessionId === sessionId)
                reader.close();
        try {
            return await this.#acp.closeSession(sessionId);
        }
        finally {
            this.#sessions.delete(sessionId);
        }
    }
    async listSessions(cursor, limit) {
        const params = {};
        if (cursor !== undefined)
            params.cursor = cursor;
        if (limit !== undefined)
            params.limit = limit;
        const result = resultRecord(await this.#acp.request('session/list', params));
        const sessions = result.sessions ?? [];
        if (!Array.isArray(sessions))
            throw new Error('Invalid ACP session list');
        const persisted = sessions.map((value) => {
            const item = resultRecord(value);
            if (typeof item.sessionId !== 'string')
                throw new Error('Invalid ACP session list entry');
            return { ...item, sessionId: item.sessionId, active: false };
        });
        const active = [...this.#sessions.values()].map(state => ({
            sessionId: state.sessionId,
            cwd: state.cwd,
            createdAt: state.createdAt,
            active: state.active === true,
        }));
        const merged = [...new Map([...persisted, ...active].map(item => [item.sessionId, item])).values()];
        return { sessions: merged, ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) };
    }
    async getSession(sessionId, afterSeq = 0) {
        const state = await this.#sessionState(sessionId);
        return { sessionId, events: state.events.filter(event => event.seq > afterSeq).slice(0, 1000) };
    }
    async readWebHistory(sessionId, { signal } = {}) {
        if (typeof sessionId !== 'string' || !sessionId)
            throw new TypeError('sessionId is required');
        throwIfAborted(signal);
        const page = resultRecord(await this.#acp.request('delta/session/history', {
            sessionId,
            afterSeq: 0,
            limit: 1000,
            webHistory: true,
        }));
        if (page?.sessionId !== sessionId || !Array.isArray(page.webEvents)
            || typeof page.webCursor !== 'number' || !Number.isSafeInteger(page.webCursor) || page.webCursor < -1 || typeof page.webOverflow !== 'boolean') {
            throw new Error('Invalid persisted Web history response');
        }
        if (page.webOverflow || page.webEvents.length > MAX_PERSISTED_HISTORY_EVENTS) {
            throw new Error('Persisted Web history exceeds the local page limit');
        }
        throwIfAborted(signal);
        if (!page.webEvents.every(isPersistedRecord))
            throw new Error('Invalid persisted Web history record');
        return { events: page.webEvents, cursor: page.webCursor };
    }
    async #sessionState(sessionId) {
        const existing = this.#sessions.get(sessionId);
        if (existing)
            return existing;
        if (!this.#persistedReplay)
            throw new Error(`Unknown ACP session: ${sessionId}`);
        const pending = this.#loading.get(sessionId);
        if (pending)
            return pending;
        const loading = (async () => {
            const records = [];
            let offset = 0;
            let header;
            for (;;) {
                const page = resultRecord(await this.#acp.request('delta/session/history', {
                    sessionId, afterSeq: offset, limit: 1000,
                }));
                if (page.sessionId !== sessionId || !Array.isArray(page.events)) {
                    throw new Error('Invalid persisted session history response');
                }
                if (!header)
                    header = record(page.header);
                if (!page.events.every(isPersistedRecord))
                    throw new Error('Invalid persisted session history record');
                records.push(...page.events);
                if (records.length > MAX_PERSISTED_HISTORY_EVENTS)
                    throw new Error('Persisted session history exceeds the local projection limit');
                if (page.nextSeq === null || page.nextSeq === undefined)
                    break;
                if (typeof page.nextSeq !== 'number' || !Number.isSafeInteger(page.nextSeq) || page.nextSeq <= offset) {
                    throw new Error('Persisted session history cursor did not advance');
                }
                offset = page.nextSeq;
            }
            const events = mapPersistedHistory(sessionId, records);
            const state = {
                sessionId,
                cwd: header?.cwd,
                createdAt: header?.createdAt,
                active: false,
                seq: events.length,
                runId: undefined,
                events,
                text: new Map(),
                emittedTools: new Set(),
            };
            this.#sessions.set(sessionId, state);
            return state;
        })().finally(() => { this.#loading.delete(sessionId); });
        this.#loading.set(sessionId, loading);
        return loading;
    }
    async resumeSession({ sessionId, cwd }) {
        const existing = this.#sessions.get(sessionId);
        if (existing?.active)
            return { sessionId, capabilities: this.#capabilities };
        if (typeof sessionId !== 'string' || !sessionId || typeof cwd !== 'string' || !cwd) {
            throw new Error('sessionId and cwd are required to resume a session');
        }
        // Project bounded history before activating the kernel session so failures cannot strand it active.
        let state = this.#persistedReplay ? await this.#sessionState(sessionId) : undefined;
        const resumed = record(await this.#acp.request('session/resume', { sessionId, cwd, mcpServers: [] }));
        if (resumed?.configOptions !== undefined && !Array.isArray(resumed.configOptions)) {
            throw new Error('Invalid ACP config option response');
        }
        state ??= { sessionId, cwd, seq: 0, events: [], text: new Map(), emittedTools: new Set() };
        const resumedConfig = sanitizeConfigOptions(resumed?.configOptions);
        if (resumedConfig !== undefined)
            state.configOptions = resumedConfig;
        state.active = true;
        this.#sessions.set(sessionId, state);
        return { sessionId, capabilities: this.#capabilities };
    }
    historyPage(sessionId, afterSeq, limit) {
        const state = this.#sessions.get(sessionId);
        return (state?.events ?? []).filter(event => event.seq > Number(afterSeq)).slice(0, limit ?? 100);
    }
    async createSession({ cwd, requestId, agentPreset, blankSessionId, blankReusable } = {}) {
        const sessionCwd = cwd ?? process.cwd();
        if (agentPreset !== undefined && (typeof agentPreset !== 'string' || !agentPreset)) {
            throw new TypeError('agentPreset must be a non-empty string');
        }
        if (blankSessionId !== undefined && (typeof blankSessionId !== 'string' || !blankSessionId)) {
            throw new TypeError('blankSessionId must be a non-empty string');
        }
        const meta = {};
        if (agentPreset !== undefined)
            meta['delta/agentPreset'] = agentPreset;
        if (blankSessionId !== undefined) {
            meta['delta/blankSessionId'] = blankSessionId;
            meta['delta/blankReusable'] = blankReusable === true;
        }
        const created = resultRecord(await this.#acp.newSession({
            cwd: sessionCwd,
            mcpServers: [],
            ...(Object.keys(meta).length === 0 ? {} : { meta }),
        }));
        if (typeof created.sessionId !== 'string' || !created.sessionId)
            throw new Error('Invalid ACP session identity');
        if (created?.configOptions !== undefined && !Array.isArray(created.configOptions)) {
            throw new Error('Invalid ACP config option response');
        }
        const configOptions = sanitizeConfigOptions(created?.configOptions);
        const existing = this.#sessions.get(created.sessionId);
        if (existing !== undefined) {
            if (!existing.active) {
                if (configOptions !== undefined)
                    existing.configOptions = configOptions;
                existing.active = true;
            }
            return { sessionId: created.sessionId, capabilities: this.#capabilities };
        }
        this.#sessions.set(created.sessionId, {
            sessionId: created.sessionId,
            cwd: sessionCwd,
            createdAt: this.#now(),
            active: true,
            requestId,
            seq: 0,
            runId: undefined,
            events: [],
            text: new Map(),
            emittedTools: new Set(),
            configOptions: configOptions ?? [],
        });
        return { sessionId: created.sessionId, capabilities: this.#capabilities };
    }
    getConfigOptions(sessionId) {
        const state = this.#sessions.get(sessionId);
        if (!state)
            throw new Error(`Unknown ACP session: ${sessionId}`);
        if (!state.active)
            throw new Error('ACP session is not active; resume before reading config');
        return { sessionId, configOptions: state.configOptions ?? [] };
    }
    async setConfigOption({ sessionId, configId, value } = {}) {
        if (typeof sessionId !== 'string' || !sessionId || typeof configId !== 'string' || !configId) {
            throw new TypeError('sessionId and configId are required');
        }
        const state = this.#sessions.get(sessionId);
        if (!state)
            throw new Error(`Unknown ACP session: ${sessionId}`);
        if (!state.active)
            throw new Error('ACP session is not active; resume before updating config');
        const result = record(await this.#acp.request('session/set_config_option', { sessionId, configId, value }));
        const configOptions = sanitizeConfigOptions(result?.configOptions);
        if (configOptions === undefined)
            throw new Error('Invalid ACP config option response');
        state.configOptions = configOptions;
        return { sessionId, configOptions };
    }
    async renameWebSession({ sessionId, title } = {}) {
        if (typeof sessionId !== 'string' || !sessionId || typeof title !== 'string') {
            throw new TypeError('sessionId and title are required');
        }
        const result = record(await this.#acp.request('delta/session/rename', { sessionId, title }));
        if (!result?.ok) {
            throw responseError(result?.error, 'Session rename failed', 'gateway/internal');
        }
        return { title: result.title, seq: result.seq };
    }
    async enqueueWebPrompt({ sessionId, requestId, text, mode, webPrompt } = {}) {
        if (typeof sessionId !== 'string' || !sessionId || typeof requestId !== 'string' || !requestId || typeof text !== 'string' || !text.trim()) {
            throw new TypeError('sessionId, requestId and non-empty text are required');
        }
        const result = record(await this.#acp.request('delta/session/queue/add', { sessionId, requestId, text, mode, webPrompt }));
        if (!result?.accepted) {
            throw responseError(result?.error, 'Queued prompt was not accepted', 'session/agent-busy');
        }
        return { accepted: true, itemId: result.itemId };
    }
    async updateWebQueue({ sessionId, itemId, action } = {}) {
        const result = record(await this.#acp.request('delta/session/queue/update', { sessionId, itemId, action }));
        if (!result?.ok) {
            throw responseError(result?.error, 'Queue update failed', 'gateway/internal');
        }
        return { accepted: true };
    }
    async resumeWebQueue({ sessionId } = {}) {
        const result = record(await this.#acp.request('delta/session/queue/resume', { sessionId }));
        if (!result?.ok) {
            throw responseError(result?.error, 'Queue resume failed', 'gateway/internal');
        }
        return { accepted: true };
    }
    async getWebAttachment({ attachment } = {}) {
        if (!attachment || typeof attachment !== 'object')
            throw new TypeError('attachment is required');
        const result = record(await this.#acp.request('delta/session/attachment', { attachment }));
        if (!result?.ok) {
            throw responseError(result?.error, 'Unable to read image attachment.', 'gateway/internal');
        }
        return { attachment: result.attachment, data: result.data };
    }
    submitPrompt({ sessionId, requestId, runId, prompt, verifyGrant, webPrompt, blocks }) {
        const state = this.#sessions.get(sessionId);
        if (!state)
            throw new Error(`Unknown ACP session: ${sessionId}`);
        if (!state.active)
            throw new Error('ACP session is not active; resume before prompting');
        if (state.runId)
            throw new Error('Session already has an active run');
        state.runId = runId;
        state.verifyGrant = verifyGrant;
        state.webPrompt = webPrompt;
        state.webBlocks = blocks;
        state.emittedTools.clear();
        state.toolInputs?.clear();
        const acceptedSeq = state.seq;
        // ACP has no separate accept acknowledgement; report acceptance now and surface failures as events.
        state.turn = this.#runTurn(state, prompt, runId, acceptedSeq);
        return { acceptedSeq };
    }
    async #runTurn(state, prompt, runId, acceptedSeq) {
        const { sessionId } = state;
        let result;
        try {
            result = await this.#runPrompt(state, prompt);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : 'ACP prompt failed';
            this.#terminalStates.set(runId, 'failed');
            this.#emitTerminal(state, runId, 'error', {
                code: 'acp.prompt_failed', message, retryable: false, runId,
            });
            this.#emitTerminal(state, runId, 'run.state', { runId, state: 'failed' });
            result = { acceptedSeq, stopReason: 'failed', error: message };
        }
        finally {
            for (const [id, pending] of this.#pending) {
                if (pending.sessionId !== sessionId || pending.runId !== runId)
                    continue;
                this.#pending.delete(id);
                pending.resolve(cancelPermissionOutcome());
            }
            state.text.clear();
            if (state.runId === runId)
                state.runId = state.turn = state.verifyGrant = state.webPrompt = state.webBlocks = undefined;
        }
        return result;
    }
    async #runPrompt(state, prompt) {
        const { sessionId, runId, webPrompt, webBlocks } = state;
        if (!runId)
            throw new Error('No matching active ACP turn');
        const input = typeof prompt === 'string' ? prompt : JSON.stringify(prompt);
        const metadata = {
            ...(this.#steer ? { 'delta/runId': runId } : {}),
            ...(webPrompt ? { 'delta/webPrompt': webPrompt } : {}),
        };
        const hasBlocks = Array.isArray(webBlocks);
        const promptBlocks = hasBlocks ? webBlocks : [{ type: 'text', text: input }];
        const result = resultRecord(Object.keys(metadata).length > 0 || hasBlocks
            ? await this.#acp.request('session/prompt', {
                sessionId,
                prompt: promptBlocks,
                ...(Object.keys(metadata).length > 0 ? { _meta: metadata } : {}),
            })
            : await this.#acp.prompt(sessionId, input));
        if (typeof result.stopReason !== 'string')
            throw new Error('Invalid ACP prompt result');
        for (const [messageId, text] of state.text) {
            this.#emitEvent(sessionId, 'message.commit', {
                messageId, role: 'assistant', content: [{ type: 'text', text }],
            }, runId);
        }
        const terminal = result.stopReason === 'cancelled' ? 'cancelled'
            : result.stopReason === 'end_turn' ? 'idle' : 'failed';
        this.#terminalStates.set(runId, terminal);
        this.#emitTerminal(state, runId, 'run.state', { runId, state: terminal, stopReason: result.stopReason });
        return { acceptedSeq: state.seq, stopReason: result.stopReason };
    }
    #emitTerminal(state, runId, type, payload) {
        try {
            this.#emitEvent(state.sessionId, type, payload, runId);
        }
        catch {
            // An event subscriber must not keep a failed turn's run lock alive.
        }
    }
    async steerPrompt({ sessionId, requestId, prompt }) {
        const state = this.#sessions.get(sessionId);
        const runId = state?.runId;
        if (!this.#steer || !state?.active || !runId || state.cancelledRun === runId || this.#terminalStates.has(runId)) {
            throw new Error('No matching active Delta turn');
        }
        if (typeof prompt !== 'string' || !prompt.trim())
            throw new TypeError('Steer requires non-empty text');
        const result = record(await this.#acp.request('delta/session/steer', { version: 1, sessionId, runId, requestId, text: prompt }));
        if (result?.accepted !== true || result.sessionId !== sessionId || result.runId !== runId || result.requestId !== requestId) {
            throw new Error('Invalid ACP steer acknowledgement');
        }
        return { accepted: true, mode: 'steer', sessionId, runId, requestId };
    }
    async cancel(runId) {
        if (this.#terminalStates.has(runId))
            return { terminalState: this.#terminalStates.get(runId) };
        const state = [...this.#sessions.values()].find(item => item.runId === runId);
        if (!runId || !state)
            throw new Error('Unknown ACP run');
        const turn = state.turn;
        await this.#acp.cancel(state.sessionId);
        state.cancelledRun = runId;
        for (const reader of this.#readers) {
            if (reader.sessionId === state.sessionId)
                reader.discard(runId);
        }
        await turn;
        return { terminalState: this.#terminalStates.get(runId) };
    }
    getPendingApproval(requestId) {
        const pending = this.#pending.get(requestId);
        if (!pending)
            return undefined;
        return {
            requestId,
            approvalId: pending.approvalId,
            sessionId: pending.sessionId,
            runId: pending.runId,
            toolName: pending.toolName,
            ...(pending.reason === undefined ? {} : { reason: pending.reason }),
            ...(pending.displayReason === undefined ? {} : { displayReason: pending.displayReason }),
        };
    }
    async resolveApproval({ requestId, decision, grantId }) {
        const pending = this.#pending.get(requestId);
        if (!pending)
            throw new Error(`Unknown ACP approval request: ${requestId}`);
        this.#pending.delete(requestId);
        let resolvedDecision = 'cancelled';
        let settled = false;
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            pending.resolve(outcome);
        };
        try {
            const binding = this.#sessions.get(pending.sessionId)?.toolInputs?.get(pending.toolCallId);
            let bindingValid = false;
            try {
                const rawInput = binding?.rawInput;
                const target = isRecord(rawInput) && typeof rawInput.file_path === 'string'
                    ? rawInput.file_path : undefined;
                bindingValid = pending.conflicted !== true
                    && binding !== undefined && binding === pending.binding && binding.conflicted !== true
                    && isToolInput(rawInput)
                    && operationHashOf({ toolName: binding.title ?? pending.toolName, target, arguments: rawInput }) === pending.operationHash;
            }
            catch {
                bindingValid = false;
            }
            if (!bindingValid) {
                settle(cancelPermissionOutcome());
            }
            else if (decision === 'allow_once') {
                let valid = false;
                try {
                    valid = this.#sessions.get(pending.sessionId)?.verifyGrant?.({
                        grantId,
                        requestId,
                        runId: pending.runId,
                        operationHash: pending.operationHash,
                    }) === true;
                }
                catch {
                    valid = false;
                }
                const option = valid && Array.isArray(pending.params.options)
                    ? pending.params.options.find((item) => isRecord(item) && item.kind === 'allow_once' && typeof item.optionId === 'string' && item.optionId.length > 0) : undefined;
                if (option) {
                    settle({ outcome: { outcome: 'selected', optionId: option.optionId } });
                    resolvedDecision = 'allow_once';
                }
                else {
                    settle(cancelPermissionOutcome());
                }
            }
            else if (decision === 'denied') {
                settle(rejectPermissionOutcome({ options: pending.params.options }));
                resolvedDecision = 'denied';
            }
            else {
                settle(cancelPermissionOutcome());
            }
        }
        catch {
            settle(cancelPermissionOutcome());
            resolvedDecision = 'cancelled';
        }
        this.#emitEvent(pending.sessionId, 'approval.resolved', {
            approvalId: pending.approvalId,
            requestId,
            decision: resolvedDecision,
            grantId: resolvedDecision === 'allow_once' ? grantId : undefined,
        }, pending.runId);
        return { accepted: resolvedDecision === 'allow_once', decision: resolvedDecision };
    }
    emitSessionError({ sessionId, code, message, retryable, runId } = {}) {
        const state = typeof sessionId === 'string' ? this.#sessions.get(sessionId) : undefined;
        if (!state || typeof sessionId !== 'string')
            throw new Error(`Unknown ACP session: ${sessionId}`);
        this.#emitEvent(sessionId, 'error', {
            code,
            message,
            retryable: retryable === true,
        }, runId);
    }
    #emitEvent(sessionId, type, payload, runId) {
        const state = this.#sessions.get(sessionId);
        if (!state)
            return;
        state.seq += 1;
        const event = createProductEvent({
            sessionId,
            eventId: `${sessionId}:${state.seq}`,
            seq: state.seq,
            type,
            payload,
            runId: runId ?? state.runId,
            occurredAt: new Date(this.#now()).toISOString(),
        });
        state.events.push(event);
        this.#emit(event);
    }
    #onServerRequest(method, params) {
        if (method !== 'session/request_permission') {
            throw Object.assign(new Error(`Unsupported ACP server request: ${method}`), { code: -32601 });
        }
        const sessionId = params?.sessionId;
        const state = typeof sessionId === 'string' ? this.#sessions.get(sessionId) : undefined;
        if (!state?.runId || !params || typeof sessionId !== 'string')
            return Promise.resolve(cancelPermissionOutcome());
        const call = record(params.toolCall ?? params.tool_call) ?? {};
        const toolCallId = call.toolCallId ?? call.id;
        if (typeof toolCallId !== 'string' || !toolCallId)
            return Promise.resolve(cancelPermissionOutcome());
        const recorded = state.toolInputs?.get(toolCallId);
        if (!recorded || recorded.conflicted === true || !isToolInput(recorded.rawInput)) {
            return Promise.resolve(cancelPermissionOutcome());
        }
        const requestInputs = ['rawInput', 'raw_input', 'arguments']
            .filter(key => Object.hasOwn(call, key))
            .map(key => call[key]);
        if (requestInputs.some(input => !sameConfigValue(recorded.rawInput, input))) {
            return Promise.resolve(cancelPermissionOutcome());
        }
        const requestedToolNames = [call.title, call.name];
        if (requestedToolNames.some(value => value !== undefined
            && (typeof value !== 'string' || value.length === 0))) {
            return Promise.resolve(cancelPermissionOutcome());
        }
        const presentToolNames = requestedToolNames.filter(value => value !== undefined);
        if (typeof recorded.title !== 'string' || !recorded.title) {
            return Promise.resolve(cancelPermissionOutcome());
        }
        if (new Set(presentToolNames).size > 1
            || presentToolNames.some(name => name !== recorded.title)) {
            return Promise.resolve(cancelPermissionOutcome());
        }
        const toolName = recorded.title;
        const rawInput = recorded.rawInput;
        const target = isRecord(rawInput) && typeof rawInput.file_path === 'string'
            ? rawInput.file_path : undefined;
        const operationHash = operationHashOf({ toolName, target, arguments: rawInput });
        const meta = record(params._meta);
        const reason = typeof meta?.['delta/reason'] === 'string' ? meta['delta/reason'] : undefined;
        const displayReason = typeof meta?.['delta/displayReason'] === 'string' ? meta['delta/displayReason'] : undefined;
        const requestId = `acp-approval:${++this.#approvalCounter}`;
        const approvalId = `acp-approval-id:${this.#approvalCounter}`;
        const deferred = Promise.withResolvers();
        this.#pending.set(requestId, {
            params, resolve: deferred.resolve, operationHash,
            runId: state.runId, sessionId, approvalId,
            toolCallId, binding: recorded, toolName, reason, displayReason,
        });
        if (!state.emittedTools.has(toolCallId)) {
            state.emittedTools.add(toolCallId);
            this.#emitEvent(sessionId, 'tool.request', {
                toolCallId, toolName, kind: 'other', arguments: rawInput, operationHash,
            }, state.runId);
        }
        this.#emitEvent(sessionId, 'approval.request', {
            approvalId,
            requestId,
            toolCallId,
            scope: 'tool.invocation',
            target,
            operationHash,
            expiresAt: this.#now() + 60_000,
        }, state.runId);
        return deferred.promise;
    }
    async *openRawDelta({ sessionId, afterSeq = 0, signal }) {
        if (!this.#live || !this.#sessions.get(sessionId)?.active)
            throw new Error('Live session unavailable');
        signal?.throwIfAborted();
        const queue = [];
        let wake, closed = false, failure;
        const close = () => {
            closed = true;
            queue.length = 0;
            this.#readers.delete(reader);
            wake?.();
        };
        const reader = { sessionId, close, discard(runId) {
                for (let i = queue.length - 1; i >= 0; i--) {
                    if (queue[i].runId === runId)
                        queue.splice(i, 1);
                }
            }, push(event) {
                if (event.seq <= afterSeq)
                    return;
                if (queue.length >= 256) {
                    failure = new Error('Live text consumer fell behind');
                    close();
                    return;
                }
                queue.push(event);
                wake?.();
            } };
        this.#readers.add(reader);
        signal?.addEventListener('abort', close, { once: true });
        try {
            while (!closed) {
                if (!queue.length)
                    await new Promise(resolve => { wake = resolve; });
                if (!closed && queue.length)
                    yield queue.shift();
            }
            signal?.throwIfAborted();
            if (failure)
                throw failure;
        }
        finally {
            signal?.removeEventListener('abort', close);
            close();
        }
    }
    #onNotification(method, params) {
        if (method === 'delta/session/text') {
            const notifiedSessionId = params?.sessionId;
            const state = typeof notifiedSessionId === 'string' ? this.#sessions.get(notifiedSessionId) : undefined;
            if (!params || !this.#live || !state?.active || !state.runId || state.cancelledRun === state.runId
                || typeof params.seq !== 'number' || !Number.isSafeInteger(params.seq) || params.seq <= (state.rawSeq ?? 0)
                || typeof params.text !== 'string' || !params.text)
                return;
            state.rawSeq = params.seq;
            const { sessionId, runId } = state;
            for (const reader of this.#readers) {
                if (reader.sessionId !== sessionId)
                    continue;
                reader.push(createProductEvent({
                    sessionId, runId, seq: params.seq, eventId: `${sessionId}:raw:${params.seq}`,
                    occurredAt: new Date(this.#now()).toISOString(), type: 'message.delta',
                    payload: { messageId: `acp-message:${sessionId}:${runId}`, role: 'assistant', raw: true, delta: params.text },
                }));
            }
            return;
        }
        if (method !== 'session/update' || !params?.sessionId || !params.update)
            return;
        const state = this.#sessions.get(params.sessionId);
        if (!state)
            return;
        const update = record(params.update);
        if (!update)
            return;
        const runId = state.runId;
        if (typeof update.toolCallId === 'string' && update.toolCallId
            && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')) {
            const rawInputs = ['rawInput', 'raw_input', 'arguments']
                .filter(key => Object.hasOwn(update, key))
                .map(key => update[key]);
            const rawInput = rawInputs[0];
            const conflictingRawInputs = rawInputs.some(value => !sameConfigValue(rawInput, value));
            const hasTitle = Object.hasOwn(update, 'title');
            const validTitle = typeof update.title === 'string' && update.title.length > 0;
            const title = typeof update.title === 'string' && validTitle ? update.title : undefined;
            const existing = state.toolInputs?.get(update.toolCallId);
            if (update.sessionUpdate === 'tool_call' && existing === undefined) {
                state.toolInputs ??= new Map();
                state.toolInputs.set(update.toolCallId, {
                    ...(title === undefined ? {} : { title }),
                    ...(rawInputs.length === 0 ? {} : { rawInput }),
                    ...(conflictingRawInputs || hasTitle && !validTitle ? { conflicted: true } : {}),
                });
            }
            else if (existing !== undefined && (hasTitle && (!validTitle || existing.title !== title)
                || conflictingRawInputs
                || rawInputs.some(value => existing.rawInput === undefined || !sameConfigValue(existing.rawInput, value)))) {
                existing.conflicted = true;
                for (const pending of this.#pending.values()) {
                    if (pending.sessionId !== params.sessionId || pending.toolCallId !== update.toolCallId)
                        continue;
                    pending.conflicted = true;
                    pending.resolve(cancelPermissionOutcome());
                }
            }
        }
        switch (update.sessionUpdate) {
            case 'config_option_update': {
                let configOptions;
                try {
                    configOptions = sanitizeConfigOptions(update.configOptions);
                }
                catch {
                    return;
                }
                if (configOptions === undefined)
                    return;
                if (sameConfigValue(configOptions, state.configOptions))
                    return;
                state.configOptions = configOptions;
                this.#emitEvent(params.sessionId, 'config.changed', { configOptions }, runId);
                return;
            }
            case 'agent_message_chunk': {
                const messageId = typeof update.messageId === 'string' && update.messageId
                    ? update.messageId : `acp-message:${params.sessionId}:${runId ?? 'idle'}`;
                const delta = textOf(update.content);
                state.text.set(messageId, `${state.text.get(messageId) ?? ''}${delta}`);
                this.#emitEvent(params.sessionId, 'message.delta', {
                    messageId, role: 'assistant', delta, durableCursor: state.seq + 1,
                }, runId);
                return;
            }
            case 'agent_thought_chunk': {
                const messageId = `acp-thought:${params.sessionId}:${runId ?? 'idle'}`;
                this.#emitEvent(params.sessionId, 'message.delta', {
                    messageId, role: 'thought', delta: textOf(update.content), durableCursor: state.seq + 1,
                }, runId);
                return;
            }
            case 'tool_call': {
                if (typeof update.toolCallId !== 'string')
                    throw new Error('Malformed ACP tool call identity');
                if (state.emittedTools.has(update.toolCallId))
                    return;
                state.emittedTools.add(update.toolCallId);
                this.#emitEvent(params.sessionId, 'tool.request', {
                    toolCallId: update.toolCallId,
                    toolName: update.title ?? 'tool',
                    kind: update.kind ?? 'other',
                    arguments: update.rawInput ?? {},
                }, runId);
                return;
            }
            case 'tool_call_update': {
                const terminal = update.status === 'completed' || update.status === 'failed';
                this.#emitEvent(params.sessionId, terminal ? 'tool.finish' : 'tool.update', {
                    toolCallId: update.toolCallId,
                    status: update.status,
                    result: update.status === 'completed' ? { content: update.content ?? [] } : undefined,
                    error: update.status === 'failed' ? 'tool failed' : undefined,
                }, runId);
                return;
            }
            default:
                return;
        }
    }
}
