import { bindSessionOperations } from '../../delta-core/src/session-operations.mjs'
import { projectWebHistoryPage } from './web-events.mjs'
import type { WebHistoryRequest, WebHistoryPage } from './web-events.mjs'
import type { WebSessionMethod } from '../../delta-core/src/session-operations.mjs'

type SessionOperation = (...args: unknown[]) => unknown
type HostOperation = (request: unknown, context?: unknown) => unknown
type SignalOperation = (signal?: AbortSignal) => unknown
export type ControllerOperations = Record<WebSessionMethod, SessionOperation>
type ProjectOperation = (request: WebHistoryRequest, signal?: AbortSignal) => unknown
export type WebProductOperations = ControllerOperations & { projectHistoryPage?: ProjectOperation }
export interface WebController {
  commands: Record<'create' | 'prompt' | 'cancel' | 'selectModel' | 'rename' | 'fork' | 'attachment' | 'updateQueue' | 'resumeQueue', HostOperation>
  listState: { list: SignalOperation; searchStream: HostOperation }
  historyController: { events(request: WebHistoryRequest, signal?: AbortSignal): WebHistoryPage | Promise<WebHistoryPage>; observeEvent: HostOperation; observeProjections: HostOperation; projections: HostOperation }
  stateController: { state: HostOperation; observeState: HostOperation; wait: HostOperation }
  webController: { follow: HostOperation }
  controlState: { control: SignalOperation }
  ctx?: { get?: (key: string) => unknown }
}


// The Remote controller retains authorization, resource filtering and source attribution.
export function createDshControllerOperations({ commands, listState, historyController, stateController, webController, controlState }: WebController) {
  return {
    listSessions: (signal?: AbortSignal) => listState.list(signal),
    searchSessions: (request: unknown, signal?: AbortSignal) => listState.searchStream(request, signal),
    createSession: (request: unknown) => commands.create(request),
    submitPrompt: (request: unknown, source: unknown) => commands.prompt(request, source),
    cancel: (request: unknown) => commands.cancel(request),
    selectModel: (request: unknown) => commands.selectModel(request),
    renameSession: (request: unknown) => commands.rename(request),
    forkSession: (request: unknown) => commands.fork(request),
    getAttachment: (request: unknown) => commands.attachment(request),
    updateQueue: (request: unknown) => commands.updateQueue(request),
    resumeQueue: (request: unknown) => commands.resumeQueue(request),
    historyPage: (request: WebHistoryRequest, signal?: AbortSignal) => historyController.events(request, signal),
    observeEvent: (request: unknown, signal?: AbortSignal) => historyController.observeEvent(request, signal),
    observeProjections: (request: unknown, signal?: AbortSignal) => historyController.observeProjections(request, signal),
    projections: (request: unknown, signal?: AbortSignal) => historyController.projections(request, signal),
    getSession: (request: unknown, signal?: AbortSignal) => stateController.state(request, signal),
    observeState: (request: unknown, signal?: AbortSignal) => stateController.observeState(request, signal),
    wait: (request: unknown, signal?: AbortSignal) => stateController.wait(request, signal),
    follow: (request: unknown, signal?: AbortSignal) => webController.follow(request, signal),
    control: (signal?: AbortSignal) => controlState.control(signal),
  }
}

export function bindWebSession(controller: WebController, ...injectedOperations: [WebProductOperations?]) {
  const hasInjectedOperations = injectedOperations.length > 0
  const productSessionOperations = hasInjectedOperations
    ? injectedOperations[0]
    : controller?.ctx?.get?.('deltaProductSessionOperations') as WebProductOperations | undefined
  if (hasInjectedOperations && productSessionOperations == null) {
    throw new TypeError('ProductCore session operations are required')
  }
  const operations = productSessionOperations ?? createDshControllerOperations(controller)
  const bound = bindSessionOperations(operations, { interactive: true })
  const projected = Object.assign(Object.create(null), bound) as typeof bound & { projectHistoryPage?: ProjectOperation }
  if (productSessionOperations?.projectHistoryPage) {
    projected.projectHistoryPage = productSessionOperations.projectHistoryPage.bind(productSessionOperations)
  } else if (!productSessionOperations) {
    // Optional read-only bridge for product consumers; the native browser protocol is unchanged.
    projected.projectHistoryPage = async (request: WebHistoryRequest, signal?: AbortSignal) => {
      if (request?.address?.kind !== 'session') {
        throw new Error('Product event projection supports ordinary session addresses only')
      }
      return projectWebHistoryPage(request, await controller.historyController.events(request, signal))
    }
  }
  return Object.freeze(projected)
}
