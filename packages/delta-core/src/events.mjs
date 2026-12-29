// Generated from packages/delta-core/src/events.mts; do not edit.
import { CONTRACT_VERSION } from './contract.mjs';
export const RUN_STATES = new Set(['running', 'idle', 'cancelled', 'failed']);
const nonEmpty = (value) => typeof value === 'string' && value.length > 0;
function requireFields(payload, fields) {
    for (const field of fields) {
        if (!nonEmpty(payload[field]))
            return field;
    }
    return undefined;
}
/** Validate envelope plus mandatory payload fields for known shared Web/ACP product events. */
export function validateProductEvent(event) {
    // Keep the original validation at the trust boundary; assertions below only
    // describe fields after the existing checks, not a new wire format.
    const candidate = event;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
        || candidate.contractVersion !== CONTRACT_VERSION
        || !nonEmpty(candidate.sessionId) || !nonEmpty(candidate.eventId)
        || !Number.isSafeInteger(candidate.seq) || candidate.seq < 1 || !nonEmpty(candidate.type)
        || typeof candidate.occurredAt !== 'string' || Number.isNaN(Date.parse(candidate.occurredAt))) {
        throw new Error('Malformed product event: rejected');
    }
    const payload = candidate.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error(`Malformed product event payload: ${candidate.type}`);
    }
    let missing;
    switch (candidate.type) {
        case 'message.delta':
            missing = requireFields(payload, ['messageId', 'role']);
            if (missing || (typeof payload.delta !== 'string' && (typeof payload.delta !== 'object' || payload.delta === null))) {
                throw new Error('Malformed product event payload: message.delta');
            }
            break;
        case 'message.commit':
            missing = requireFields(payload, ['messageId', 'role']);
            if (missing || !Array.isArray(payload.content))
                throw new Error('Malformed product event payload: message.commit');
            break;
        case 'tool.request':
            missing = requireFields(payload, ['toolCallId', 'toolName', 'kind']);
            if (missing)
                throw new Error('Malformed product event payload: tool.request');
            break;
        case 'tool.update':
        case 'tool.finish':
            missing = requireFields(payload, ['toolCallId', 'status']);
            if (missing)
                throw new Error(`Malformed product event payload: ${candidate.type}`);
            break;
        case 'approval.request':
            missing = requireFields(payload, ['approvalId', 'requestId', 'toolCallId', 'scope', 'operationHash']);
            if (missing || !Number.isFinite(payload.expiresAt))
                throw new Error('Malformed product event payload: approval.request');
            break;
        case 'approval.resolved':
            missing = requireFields(payload, ['approvalId', 'requestId', 'decision']);
            if (missing)
                throw new Error('Malformed product event payload: approval.resolved');
            break;
        case 'run.state':
            missing = requireFields(payload, ['runId', 'state']);
            if (missing || !RUN_STATES.has(payload.state))
                throw new Error('Malformed product event payload: run.state');
            break;
        case 'error':
            missing = requireFields(payload, ['code', 'message']);
            if (missing || typeof payload.retryable !== 'boolean')
                throw new Error('Malformed product event payload: error');
            break;
        case 'artifact.ready':
            missing = requireFields(payload, ['artifactId', 'name', 'mimeType', 'reference']);
            if (missing || !Number.isFinite(payload.size))
                throw new Error('Malformed product event payload: artifact.ready');
            break;
        case 'capabilities.changed':
            if (!Array.isArray(payload.capabilities))
                throw new Error('Malformed product event payload: capabilities.changed');
            break;
        case 'config.changed':
            if (!Array.isArray(payload.configOptions))
                throw new Error('Malformed product event payload: config.changed');
            break;
        default:
            // Unknown optional event types remain forward compatible.
            break;
    }
    return event;
}
/** Single event envelope builder shared by live adapters and persisted projections. */
export function createProductEvent({ sessionId, eventId, seq, type, payload, runId, occurredAt }) {
    return Object.freeze(validateProductEvent({
        contractVersion: CONTRACT_VERSION,
        sessionId,
        ...(runId ? { runId } : {}),
        eventId,
        seq,
        type,
        payload,
        occurredAt: occurredAt ?? new Date().toISOString(),
    }));
}
