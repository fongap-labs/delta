// Generated from packages/delta-runtime/src/headless-product.mts; do not edit.
import { createInterface } from 'node:readline';
import { serializeError } from './product-transport.mjs';
import { CONTRACT_VERSION, ProductCore, invokeProductMethod } from '../../delta-core/src/index.mjs';
const METHODS = new Set([
    'listSessions', 'getSession', 'historyPage', 'createSession', 'resumeSession',
    'submitPrompt', 'queuePrompt', 'cancel', 'resolveApproval', 'revokeGrant',
    'getConfigOptions', 'setConfigOption', 'getCapabilities', 'subscribe', 'unsubscribe',
]);
/**
 * Headless JSON-lines adapter over the unified product API.
 * It loads no UI assets and never imports an execution engine directly.
 */
export async function startHeadlessProduct({ adapter, host = {}, input = process.stdin, output = process.stdout }) {
    const core = new ProductCore({ adapter, host });
    await core.start();
    const subscriptions = new Map();
    let nextSubscription = 0;
    const write = (message) => output.write(`${JSON.stringify(message)}\n`);
    const lines = createInterface({ input, crlfDelay: Infinity });
    const pending = new Set();
    lines.on('line', line => {
        if (!line.trim())
            return;
        let message;
        try {
            message = JSON.parse(line);
        }
        catch {
            write({ id: null, error: { message: 'Invalid JSON request' } });
            return;
        }
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            write({ id: null, error: { message: 'Invalid product request' } });
            return;
        }
        const { id, method, params = {} } = message;
        const task = (async () => {
            try {
                if (!METHODS.has(method ?? ''))
                    throw new Error(`Unsupported product method: ${method}`);
                if (method === 'subscribe') {
                    const channel = `sub:${++nextSubscription}`;
                    const unsubscribe = core.subscribe(params.sessionId, params.afterSeq, event => {
                        write({ notification: 'product.event', channel, event });
                    });
                    subscriptions.set(channel, unsubscribe);
                    write({ id, result: { channel } });
                    return;
                }
                if (method === 'unsubscribe') {
                    subscriptions.get(params.channel)?.();
                    subscriptions.delete(params.channel);
                    write({ id, result: true });
                    return;
                }
                write({ id, result: await invokeProductMethod(core, method, params) });
            }
            catch (error) {
                const { name, message, status } = serializeError(error);
                write({ id, error: { name, message, status } });
            }
        })();
        pending.add(task);
        void task.finally(() => pending.delete(task));
    });
    let stopping;
    function stop() {
        return stopping ??= Promise.resolve().then(async () => {
            lines.close();
            for (const unsubscribe of subscriptions.values())
                unsubscribe();
            subscriptions.clear();
            return core.stop();
        });
    }
    const closed = new Promise((resolve, reject) => {
        lines.once('close', () => {
            // EOF removes the only approval responder. Cancel before draining pending prompts.
            void stop().then(async (exit) => {
                await Promise.allSettled([...pending]);
                return exit;
            }).then(resolve, reject);
        });
    });
    return {
        core,
        contractVersion: CONTRACT_VERSION,
        closed,
        stop,
    };
}
