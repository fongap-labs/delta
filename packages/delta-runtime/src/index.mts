export { AcpRuntimeClient } from './acp-client.mjs'
export {
  attachChannelProductHost,
  createChannelProductClient,
  createInProcessProductClient,
  createMemoryChannelPair,
} from './product-transport.mjs'
export { startHeadlessProduct } from './headless-product.mjs'

/** Build the ACP permission outcome that rejects a tool request once, or cancels if no reject option exists. */
export function rejectPermissionOutcome(params: { options?: unknown } | undefined) {
  const options = Array.isArray(params?.options) ? params.options : []
  const reject = options.find((option: unknown): option is { kind: 'reject_once'; optionId: string } => !!option && typeof option === 'object' && 'kind' in option && option.kind === 'reject_once' && 'optionId' in option && typeof option.optionId === 'string')
  return reject
    ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

/** Build the ACP permission outcome required when a prompt turn is cancelled while permission is pending. */
export function cancelPermissionOutcome() {
  return { outcome: { outcome: 'cancelled' } }
}
