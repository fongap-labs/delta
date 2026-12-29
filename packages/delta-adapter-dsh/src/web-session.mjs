// Generated from packages/delta-adapter-dsh/src/web-session.mts; do not edit.
import { bindSessionOperations } from '../../delta-core/src/session-operations.mjs';
import { projectWebHistoryPage } from './web-events.mjs';
// The Remote controller retains authorization, resource filtering and source attribution.
export function createDshControllerOperations({ commands, listState, historyController, stateController, webController, controlState }) {
    return {
        listSessions: (signal) => listState.list(signal),
        searchSessions: (request, signal) => listState.searchStream(request, signal),
        createSession: (request) => commands.create(request),
        submitPrompt: (request, source) => commands.prompt(request, source),
        cancel: (request) => commands.cancel(request),
        selectModel: (request) => commands.selectModel(request),
        renameSession: (request) => commands.rename(request),
        forkSession: (request) => commands.fork(request),
        getAttachment: (request) => commands.attachment(request),
        updateQueue: (request) => commands.updateQueue(request),
        resumeQueue: (request) => commands.resumeQueue(request),
        historyPage: (request, signal) => historyController.events(request, signal),
        observeEvent: (request, signal) => historyController.observeEvent(request, signal),
        observeProjections: (request, signal) => historyController.observeProjections(request, signal),
        projections: (request, signal) => historyController.projections(request, signal),
        getSession: (request, signal) => stateController.state(request, signal),
        observeState: (request, signal) => stateController.observeState(request, signal),
        wait: (request, signal) => stateController.wait(request, signal),
        follow: (request, signal) => webController.follow(request, signal),
        control: (signal) => controlState.control(signal),
    };
}
export function bindWebSession(controller, ...injectedOperations) {
    const hasInjectedOperations = injectedOperations.length > 0;
    const productSessionOperations = hasInjectedOperations
        ? injectedOperations[0]
        : controller?.ctx?.get?.('deltaProductSessionOperations');
    if (hasInjectedOperations && productSessionOperations == null) {
        throw new TypeError('ProductCore session operations are required');
    }
    const operations = productSessionOperations ?? createDshControllerOperations(controller);
    const bound = bindSessionOperations(operations, { interactive: true });
    const projected = Object.assign(Object.create(null), bound);
    if (productSessionOperations?.projectHistoryPage) {
        projected.projectHistoryPage = productSessionOperations.projectHistoryPage.bind(productSessionOperations);
    }
    else if (!productSessionOperations) {
        // Optional read-only bridge for product consumers; the native browser protocol is unchanged.
        projected.projectHistoryPage = async (request, signal) => {
            if (request?.address?.kind !== 'session') {
                throw new Error('Product event projection supports ordinary session addresses only');
            }
            return projectWebHistoryPage(request, await controller.historyController.events(request, signal));
        };
    }
    return Object.freeze(projected);
}
