// Generated from packages/delta-core/src/session-operations.mts; do not edit.
// Keep stream return values and cancellation signals intact across the host boundary.
const sessionMethods = ['listSessions', 'getSession', 'createSession', 'submitPrompt', 'cancel', 'historyPage'];
const interactiveMethods = [
    'searchSessions', 'selectModel', 'renameSession', 'forkSession', 'getAttachment', 'updateQueue',
    'resumeQueue', 'observeEvent', 'observeProjections', 'projections', 'observeState', 'wait', 'follow', 'control',
];
export const CORE_SESSION_METHODS = Object.freeze([...sessionMethods, 'resumeSession']);
export const WEB_SESSION_METHODS = Object.freeze([...sessionMethods, ...interactiveMethods]);
export function bindSessionOperations(adapter, { interactive = false } = {}) {
    const operations = Object.create(null);
    for (const name of interactive ? WEB_SESSION_METHODS : CORE_SESSION_METHODS) {
        if (typeof adapter[name] !== 'function')
            throw new TypeError(`Missing session operation: ${name}`);
        operations[name] = adapter[name].bind(adapter);
    }
    return Object.freeze(operations);
}
