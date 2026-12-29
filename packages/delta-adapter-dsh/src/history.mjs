// Generated from packages/delta-adapter-dsh/src/history.mts; do not edit.
import { operationHashOf } from '../../delta-core/src/security.mjs';
import { createProductEvent } from '../../delta-core/src/events.mjs';
const textOf = (content) => Array.isArray(content) ? content.map((part) => part && typeof part === 'object' && 'type' in part && part.type === 'text' && 'text' in part ? part.text ?? '' : '').join('') : '';
function objectOf(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
function contentOf(message) {
    const text = textOf(message?.content);
    return text ? [{ type: 'text', text }] : [];
}
function terminalState(reason) {
    if (reason === 'completed')
        return 'idle';
    if (reason === 'cancelled')
        return 'cancelled';
    return 'failed';
}
/**
 * Project persisted DSH log records into the stable delta product event subset.
 * Approvals and internal reasoning are intentionally not replayed as actionable history.
 */
export function mapPersistedHistory(sessionId, records) {
    const events = [];
    let currentRun;
    for (const record of records) {
        if (!record || typeof record.type !== 'string' || !Number.isSafeInteger(record.seq) || record.seq < 0) {
            throw new Error('Malformed persisted DSH session record');
        }
        const occurredAt = new Date(typeof record.time === 'number' ? record.time : 0).toISOString();
        const data = objectOf(record.data);
        const message = objectOf(data?.message);
        let type;
        let payload;
        let runId;
        if (record.type === 'user/message') {
            if (objectOf(data?.source)?.kind !== 'user')
                continue;
            const content = contentOf(data);
            if (!content.length)
                continue;
            type = 'message.commit';
            payload = { messageId: data?.id ?? `history:user:${record.seq}`, role: 'user', content };
            runId = currentRun;
        }
        else if (record.type === 'assistant/message') {
            const content = contentOf(message);
            if (!content.length)
                continue;
            type = 'message.commit';
            payload = { messageId: message?.id ?? `history:assistant:${record.seq}`, role: 'assistant', content };
            runId = currentRun;
        }
        else if (record.type === 'tool/call') {
            const raw = data?.arguments;
            let args = raw;
            if (typeof raw === 'string') {
                try {
                    args = JSON.parse(raw);
                }
                catch {
                    args = raw;
                }
            }
            const toolName = data?.name ?? 'tool';
            const target = args && typeof args === 'object' && 'file_path' in args && typeof args.file_path === 'string' ? args.file_path : undefined;
            type = 'tool.request';
            payload = {
                toolCallId: data?.callId,
                toolName,
                kind: 'other',
                arguments: args,
                operationHash: operationHashOf({ toolName, target, arguments: args }),
            };
            runId = currentRun;
        }
        else if (record.type === 'tool/result') {
            const failed = message?.isError === true;
            type = 'tool.finish';
            payload = {
                toolCallId: message?.toolCallId,
                status: failed ? 'failed' : 'completed',
                ...(failed ? { error: textOf(message?.content) || 'tool failed' } : { result: { content: message?.content ?? [] } }),
            };
            runId = currentRun;
        }
        else if (record.type === 'turn/start') {
            currentRun = `history:${sessionId}:turn:${data?.turn ?? 'unknown'}`;
            type = 'run.state';
            payload = { runId: currentRun, state: 'running' };
            runId = currentRun;
        }
        else if (record.type === 'turn/end') {
            const state = terminalState(objectOf(data?.reason)?.kind);
            type = 'run.state';
            payload = { runId: currentRun ?? `history:${sessionId}:turn:${data?.turn ?? 'unknown'}`, state, stopReason: objectOf(data?.reason)?.kind };
            runId = currentRun ?? `history:${sessionId}:turn:${data?.turn ?? 'unknown'}`;
        }
        else {
            continue;
        }
        const seq = events.length + 1;
        events.push(createProductEvent({
            sessionId,
            runId,
            eventId: `${sessionId}:history:${seq}`,
            seq,
            type,
            payload,
            occurredAt,
        }));
    }
    return events;
}
