/**
 * P2 engine process contract acceptance.
 *
 * Drives an independent DSH engine process from a clean directory through the
 * official SDK client (the single adapter) and verifies the minimal contract:
 * initialize handshake, structured denials, abnormal engine exit reported to
 * the host without hanging it, and process cleanup on close.
 *
 * Only isolated samples are used: a temporary clean directory, temporary
 * Harness homes and a scrubbed child environment; no real user data or
 * credentials are read. Run `pnpm run build` first.
 */
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepareCleanEngine, REPO_ROOT } from './engine-clean-room.mjs'

const SDK_CLIENT = join(REPO_ROOT, 'packages', 'sdk', 'client', 'lib', 'index.js')
if (!existsSync(SDK_CLIENT)) throw new Error(`missing ${SDK_CLIENT}; run pnpm run build first`)
const { HarnessClient, JsonRpcResponseError, TransportClosedError } = await import(pathToFileURL(SDK_CLIENT).href)

/** Parent environment without credentials or Delta/Harness runtime state. */
function scrubbedEnv() {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/iu.test(name)) continue
    if (/^(?:DSH|DELTA)_/iu.test(name)) continue
    env[name] = value
  }
  return env
}

/** A closed transport, also when start() aggregates several causes. */
function isTransportClosed(error) {
  const parts = Array.isArray(error?.errors) ? error.errors : [error]
  return parts.some(part => part instanceof TransportClosedError)
}

const root = prepareCleanEngine()
const clients = []
/** Own every client so cleanup runs even when an assertion fails. */
function own(client) {
  clients.push(client)
  return client
}

try {
  const dshBin = join(root, 'lib', 'bin.js')
  const options = {
    dshBin,
    profile: 'sdk',
    processCwd: root,
    initializeTimeoutMs: 120_000,
    requestTimeoutMs: 60_000,
    env: scrubbedEnv(),
  }

  // Minimal contract: handshake, request/result and error envelopes.
  const init = { cwd: root, provider: 'deepseek-official', model: 'deepseek-v4-flash' }
  const client = own(new HarnessClient({ ...options, dshHome: join(root, 'home-contract') }))
  const initialized = await client.initialize(init)
  console.log(`engine-process-contract: initialize ${JSON.stringify(initialized ?? null).slice(0, 200)}`)

  await assert.rejects(
    client.request('contract/unknown-method', {}),
    error => error instanceof JsonRpcResponseError,
    'an unknown method must be denied with a JSON-RPC error response',
  )
  await assert.rejects(
    client.request('session/prompt', {}),
    error => error instanceof JsonRpcResponseError,
    'a request with missing required params must be denied with a JSON-RPC error response',
  )
  console.log('engine-process-contract: denials are structured JSON-RPC errors')

  // Cleanup: close reclaims the engine process and stays idempotent.
  await client.close()
  await client.close()
  console.log('engine-process-contract: close is clean and idempotent')

  // Abnormal exit: the engine dies during startup; the host survives and gets a typed error.
  const crashing = own(new HarnessClient({
    ...options,
    dshHome: join(root, 'home-crash'),
    env: { ...scrubbedEnv(), NODE_OPTIONS: '--import=data:text/javascript,process.exit(41)' },
  }))
  await assert.rejects(crashing.initialize(init), isTransportClosed, 'a dead engine must surface TransportClosedError')
  await crashing.close()
  console.log('engine-process-contract: abnormal engine exit is reported and cleaned up')

  console.log('engine-process-contract ok')
} catch (error) {
  console.error('engine-process-contract failed:', error)
  process.exitCode = 1
} finally {
  for (const client of clients) {
    try {
      await client.close()
    } catch {
      // The client may already be closed or its transport gone; cleanup continues.
    }
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  } catch (error) {
    console.error(`engine-process-contract: could not remove ${root}: ${error?.code ?? error}`)
    process.exitCode = 1
  }
}
