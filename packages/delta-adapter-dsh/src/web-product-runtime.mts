import { registerExternalUiMetadata } from './web-ui-metadata.mjs'
import { ProductCore } from '../../delta-core/src/index.mjs'
import { WEB_SESSION_METHODS } from '../../delta-core/src/session-operations.mjs'
import { projectWebHistoryPage } from './web-events.mjs'
import { createDshControllerOperations } from './web-session.mjs'
import {
  DshWebAcpKernel,
  createInProcessWebAcpAdapter,
  createWebAcpHost,
  resolveWebRuntimeRoot,
} from './web-acp-kernel.mjs'
import type { AdoptedMethod, CordisContext } from './web-acp-kernel.mjs'
import type { WebController, WebProductOperations } from './web-session.mjs'
import type { WebHistoryRequest } from './web-events.mjs'
import type { Capability, KernelAdapter } from '../../delta-core/src/index.mjs'
import type { ProductEvent } from '../../delta-core/src/events.mjs'
import type { WebSessionMethod } from '../../delta-core/src/session-operations.mjs'

type RuntimeController = WebController & { ctx?: CordisContext }
type WebKernel = Pick<DshWebAcpKernel, 'start' | 'createSession' | AdoptedMethod> &
  Partial<Pick<DshWebAcpKernel, 'stop' | 'setEventSink' | 'resolveApproval' | 'canCreate' | 'getAttachment' | 'historyPage' | 'ownsSession' | 'invokeWithAdoption' | 'bindProductApproval'>>
type RuntimeOptions = {
  kernel?: WebKernel
  requireAcp?: boolean
  runtimeRoot?: string
  acp?: Awaited<ReturnType<typeof createInProcessWebAcpAdapter>>
  host?: ReturnType<typeof createWebAcpHost>
}
function isAdoptedMethod(method: WebSessionMethod): method is AdoptedMethod {
  return method === 'submitPrompt' || method === 'cancel' || method === 'selectModel' ||
    method === 'updateQueue' || method === 'resumeQueue' || method === 'renameSession'
}
function sessionIdOf(value: unknown): unknown {
  return value && typeof value === 'object' && 'sessionId' in value ? value.sessionId : undefined
}

export class DshWebKernelAdapter implements KernelAdapter {
  kernelId = 'dsh-web'
  webSessionSurface = true
  #operations: ReturnType<typeof createDshControllerOperations>
  #kernel: WebKernel | undefined

  constructor(controller: WebController, { kernel }: { kernel?: WebKernel } = {}) {
    this.#operations = createDshControllerOperations(controller)
    this.#kernel = kernel
  }

  async initialize(): Promise<{ kernelId: string; capabilities: Capability[] }> {
    if (this.#kernel) await this.#kernel.start()
    return {
      kernelId: this.kernelId,
      capabilities: [
        { id: 'web.session.operations', status: 'supported' },
        this.#kernel && typeof this.#kernel.resolveApproval === 'function'
          ? { id: 'approval.resolve', status: 'supported' }
          : { id: 'approval.resolve', status: 'unsupported', reason: 'Web ACP kernel is not configured' },
      ],
    }
  }

  start(emit: (event: ProductEvent) => void) {
    this.#emit = typeof emit === 'function' ? emit : () => {}
    this.#kernel?.setEventSink?.(event => this.#emit(event))
  }

  async stop() {
    this.#emit = () => {}
    this.#kernel?.setEventSink?.(() => {})
    await this.#kernel?.stop?.()
  }

  #emit: (event: ProductEvent) => void = () => {}

  async resolveApproval(request: Parameters<KernelAdapter['resolveApproval']>[0]) {
    const kernel = this.#kernel
    if (!kernel || typeof kernel.resolveApproval !== 'function') {
      throw new Error('Web ACP kernel does not support approval resolution')
    }
    return kernel.resolveApproval(request)
  }

  invokeWebSessionOperation(method: WebSessionMethod, args: unknown[]) {
    const kernel = this.#kernel
    if (kernel) {
      if (method === 'createSession' && (typeof kernel.canCreate !== 'function' || kernel.canCreate(args[0]))) {
        return Reflect.apply(kernel.createSession, kernel, args)
      }
      if (method === 'getAttachment' && typeof kernel.getAttachment === 'function') {
        return Reflect.apply(kernel.getAttachment, kernel, args)
      }
      if (method === 'historyPage' && typeof kernel.historyPage === 'function') {
        return Reflect.apply(kernel.historyPage, kernel, [args[0], args[1], () => Reflect.apply(this.#operations.historyPage, undefined, args)])
      }
      if (isAdoptedMethod(method)) {
        if (typeof kernel.ownsSession === 'function' && kernel.ownsSession(sessionIdOf(args[0]))) {
          return Reflect.apply(kernel[method], kernel, args)
        }
        if (typeof kernel.invokeWithAdoption === 'function') {
          return kernel.invokeWithAdoption(method, args, () => Reflect.apply(this.#operations[method], undefined, args))
        }
      }
    }
    const operation = this.#operations[method]
    if (typeof operation !== 'function') throw new Error(`Unsupported DSH Web session operation: ${method}`)
    return Reflect.apply(operation, undefined, args)
  }
}

export async function createDshWebProductRuntime(controller: RuntimeController, options: RuntimeOptions = {}) {
  let kernel = options.kernel
  if (!kernel) {
    const ctx = controller?.ctx
    const hasCordisContext = typeof ctx?.get === 'function' && ctx.get('agents') !== undefined
    if (hasCordisContext || options.requireAcp) {
      if (!hasCordisContext) throw new TypeError('A Cordis Web controller context is required for the ACP kernel')
      const runtimeRoot = options.runtimeRoot ?? resolveWebRuntimeRoot()
      const acp = options.acp ?? await createInProcessWebAcpAdapter({ controller, runtimeRoot })
      kernel = new DshWebAcpKernel({
        acp: acp.adapter,
        host: options.host ?? createWebAcpHost(controller, { scopeTarget: acp.scopeTarget }),
      })
    } else if (process.env.DELTA_DESKTOP_NATIVE === '1') {
      throw new Error('Delta in-process ACP Web kernel is not configured')
    }
  }

  const core = new ProductCore({ adapter: new DshWebKernelAdapter(controller, { kernel }) })
  if (kernel && typeof kernel.bindProductApproval === 'function') {
    kernel.bindProductApproval({
      resolveApproval: request => core.resolveApproval(request),
      verifyGrant: options => core.security.verifyGrant(options),
    })
  }
  try {
    await core.start()
  } catch (error) {
    await Promise.resolve(kernel?.stop?.()).catch(() => {})
    throw error
  }

  if (process.env.DELTA_EXTERNAL_UI === '1') {
    const root = resolveWebRuntimeRoot()
    if (!root) throw new Error('Product backend root is unavailable.')
    await registerExternalUiMetadata(controller.ctx, root)
  }

  const operations: Partial<WebProductOperations> = Object.create(null)
  for (const method of WEB_SESSION_METHODS) {
    operations[method] = (...args: unknown[]) => core.invokeWebSessionOperation(method, ...args)
  }
  operations.projectHistoryPage = async (request: WebHistoryRequest, signal?: AbortSignal) => {
    if (request?.address?.kind !== 'session') {
      throw new Error('Product event projection supports ordinary session addresses only')
    }
    const page = await core.invokeWebSessionOperation('historyPage', request, signal)
    return projectWebHistoryPage(request, page)
  }

  // All supported methods are populated from the shared immutable method list.
  if (!WEB_SESSION_METHODS.every(method => typeof operations[method] === 'function')) {
    throw new Error('Product session operation table is incomplete')
  }
  return Object.freeze({
    operations: Object.freeze(operations as WebProductOperations),
    stop: () => core.stop(),
  })
}
