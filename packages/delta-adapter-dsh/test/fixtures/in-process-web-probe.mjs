import { renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ProductCore } from '../../../delta-core/src/index.mjs'
import { DshAcpAdapter } from '../../src/index.mjs'
import { createAcpStreamPair, createInProcessAcpClientFactory } from '../../src/in-process-acp-client.mjs'

export const name = 'delta-in-process-acp-probe'
export const inject = ['agents', 'llm', 'sessionPersistence', 'sessions']

function writeResult(path, result) {
  const temporary = `${path}.tmp`
  writeFileSync(temporary, JSON.stringify(result))
  renameSync(temporary, path)
}

export function apply(ctx) {
  const resultPath = process.env.DELTA_WEB_ACP_PROBE_RESULT
  const cwd = process.env.DELTA_WEB_ACP_PROBE_CWD
  const runtimeRoot = process.env.DELTA_DSH_CANDIDATE_ROOT
  const provider = process.env.DELTA_WEB_ACP_PROBE_PROVIDER ?? 'delta-local'
  const model = process.env.DELTA_WEB_ACP_PROBE_MODEL ?? 'delta-deterministic'
  if (!resultPath || !cwd || !runtimeRoot) throw new Error('In-process ACP probe environment is incomplete')

  void (async () => {
    let core
    try {
      const runtimeRequire = createRequire(resolve(runtimeRoot, 'lib', 'bin.js'))
      const sdk = await import(pathToFileURL(runtimeRequire.resolve('@agentclientprotocol/sdk')).href)
      const plugin = await import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/dsh-acp')).href)
      const [clientStream, serverStream] = createAcpStreamPair()
      plugin.apply(ctx, { provider, model, stream: serverStream })

      const adapter = new DshAcpAdapter({
        clientFactory: createInProcessAcpClientFactory({ sdk, stream: clientStream }),
      })
      core = new ProductCore({ adapter })
      await core.start()
      const capabilities = core.getCapabilities().map(item => ({ id: item.id, status: item.status }))
      const { sessionId } = await core.createSession({ cwd, requestId: 'web-in-process-probe-create' })
      const events = []
      const terminal = Promise.withResolvers()
      core.subscribe(sessionId, 0, event => {
        events.push(event)
        if (event.type === 'run.state' && ['idle', 'cancelled', 'failed'].includes(event.payload.state)) {
          terminal.resolve(event)
        }
      })
      const accepted = await core.submitPrompt({
        sessionId,
        requestId: 'web-in-process-probe-prompt',
        prompt: 'In-process web probe prompt',
      })
      let timer
      const final = await Promise.race([
        terminal.promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('In-process web probe turn timed out')), 30_000)
        }),
      ]).finally(() => clearTimeout(timer))
      await core.stop()
      core = undefined
      writeResult(resultPath, {
        ok: true,
        pid: process.pid,
        sessionId,
        capabilities,
        runId: accepted.runId,
        terminal: final.payload.state,
        stopReason: final.payload.stopReason,
        messages: events
          .filter(event => event.type === 'message.commit')
          .map(event => ({ role: event.payload.role, text: event.payload.content[0]?.text })),
      })
    } catch (error) {
      writeResult(resultPath, {
        ok: false,
        pid: process.pid,
        error: error instanceof Error ? error.message : String(error),
      })
      await core?.stop().catch(() => {})
    }
  })()
}
