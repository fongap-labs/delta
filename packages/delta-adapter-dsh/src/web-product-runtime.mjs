// Generated from packages/delta-adapter-dsh/src/web-product-runtime.mts; do not edit.
import { ProductCore } from '../../delta-core/src/index.mjs';
import { WEB_SESSION_METHODS } from '../../delta-core/src/session-operations.mjs';
import { projectWebHistoryPage } from './web-events.mjs';
import { createDshControllerOperations } from './web-session.mjs';
import { DshWebAcpKernel, createInProcessWebAcpAdapter, createWebAcpHost, resolveWebRuntimeRoot, } from './web-acp-kernel.mjs';
function isAdoptedMethod(method) {
    return method === 'submitPrompt' || method === 'cancel' || method === 'selectModel' ||
        method === 'updateQueue' || method === 'resumeQueue' || method === 'renameSession';
}
function sessionIdOf(value) {
    return value && typeof value === 'object' && 'sessionId' in value ? value.sessionId : undefined;
}
export class DshWebKernelAdapter {
    kernelId = 'dsh-web';
    webSessionSurface = true;
    #operations;
    #kernel;
    constructor(controller, { kernel } = {}) {
        this.#operations = createDshControllerOperations(controller);
        this.#kernel = kernel;
    }
    async initialize() {
        if (this.#kernel)
            await this.#kernel.start();
        return {
            kernelId: this.kernelId,
            capabilities: [
                { id: 'web.session.operations', status: 'supported' },
                this.#kernel && typeof this.#kernel.resolveApproval === 'function'
                    ? { id: 'approval.resolve', status: 'supported' }
                    : { id: 'approval.resolve', status: 'unsupported', reason: 'Web ACP kernel is not configured' },
            ],
        };
    }
    start(emit) {
        this.#emit = typeof emit === 'function' ? emit : () => { };
        this.#kernel?.setEventSink?.(event => this.#emit(event));
    }
    async stop() {
        this.#emit = () => { };
        this.#kernel?.setEventSink?.(() => { });
        await this.#kernel?.stop?.();
    }
    #emit = () => { };
    async resolveApproval(request) {
        const kernel = this.#kernel;
        if (!kernel || typeof kernel.resolveApproval !== 'function') {
            throw new Error('Web ACP kernel does not support approval resolution');
        }
        return kernel.resolveApproval(request);
    }
    invokeWebSessionOperation(method, args) {
        const kernel = this.#kernel;
        if (kernel) {
            if (method === 'createSession' && (typeof kernel.canCreate !== 'function' || kernel.canCreate(args[0]))) {
                return Reflect.apply(kernel.createSession, kernel, args);
            }
            if (method === 'getAttachment' && typeof kernel.getAttachment === 'function') {
                return Reflect.apply(kernel.getAttachment, kernel, args);
            }
            if (method === 'historyPage' && typeof kernel.historyPage === 'function') {
                return Reflect.apply(kernel.historyPage, kernel, [args[0], args[1], () => Reflect.apply(this.#operations.historyPage, undefined, args)]);
            }
            if (isAdoptedMethod(method)) {
                if (typeof kernel.ownsSession === 'function' && kernel.ownsSession(sessionIdOf(args[0]))) {
                    return Reflect.apply(kernel[method], kernel, args);
                }
                if (typeof kernel.invokeWithAdoption === 'function') {
                    return kernel.invokeWithAdoption(method, args, () => Reflect.apply(this.#operations[method], undefined, args));
                }
            }
        }
        const operation = this.#operations[method];
        if (typeof operation !== 'function')
            throw new Error(`Unsupported DSH Web session operation: ${method}`);
        return Reflect.apply(operation, undefined, args);
    }
}
export async function createDshWebProductRuntime(controller, options = {}) {
    let kernel = options.kernel;
    if (!kernel) {
        const ctx = controller?.ctx;
        const hasCordisContext = typeof ctx?.get === 'function' && ctx.get('agents') !== undefined;
        if (hasCordisContext || options.requireAcp) {
            if (!hasCordisContext)
                throw new TypeError('A Cordis Web controller context is required for the ACP kernel');
            const runtimeRoot = options.runtimeRoot ?? resolveWebRuntimeRoot();
            const acp = options.acp ?? await createInProcessWebAcpAdapter({ controller, runtimeRoot });
            kernel = new DshWebAcpKernel({
                acp: acp.adapter,
                host: options.host ?? createWebAcpHost(controller, { scopeTarget: acp.scopeTarget }),
            });
        }
        else if (process.env.DELTA_DESKTOP_NATIVE === '1') {
            throw new Error('Delta in-process ACP Web kernel is not configured');
        }
    }
    const core = new ProductCore({ adapter: new DshWebKernelAdapter(controller, { kernel }) });
    if (kernel && typeof kernel.bindProductApproval === 'function') {
        kernel.bindProductApproval({
            resolveApproval: request => core.resolveApproval(request),
            verifyGrant: options => core.security.verifyGrant(options),
        });
    }
    try {
        await core.start();
    }
    catch (error) {
        await Promise.resolve(kernel?.stop?.()).catch(() => { });
        throw error;
    }
    const operations = Object.create(null);
    for (const method of WEB_SESSION_METHODS) {
        operations[method] = (...args) => core.invokeWebSessionOperation(method, ...args);
    }
    operations.projectHistoryPage = async (request, signal) => {
        if (request?.address?.kind !== 'session') {
            throw new Error('Product event projection supports ordinary session addresses only');
        }
        const page = await core.invokeWebSessionOperation('historyPage', request, signal);
        return projectWebHistoryPage(request, page);
    };
    // All supported methods are populated from the shared immutable method list.
    if (!WEB_SESSION_METHODS.every(method => typeof operations[method] === 'function')) {
        throw new Error('Product session operation table is incomplete');
    }
    return Object.freeze({
        operations: Object.freeze(operations),
        stop: () => core.stop(),
    });
}
