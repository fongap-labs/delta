import { renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function writeResult(path, result) {
  const temporary = `${path}.tmp`
  writeFileSync(temporary, JSON.stringify(result))
  renameSync(temporary, path)
}

export async function waitFor(predicate, timeoutMs = 20_000, message = 'Web product kernel probe timed out') {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await new Promise(resolveTick => setTimeout(resolveTick, 50))
  }
  throw new Error(message)
}

export async function installApprovalProbe(ctx, cwd, records) {
  const runtimeRoot = resolve(dirname(process.argv[1]), '..')
  const runtimeRequire = createRequire(join(runtimeRoot, 'lib', 'bin.js'))
  const { defineTool } = await import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/dsh-tools')).href)
  const tools = ctx.get('tools')
  if (!tools || typeof tools.register !== 'function') throw new Error('DSH tools service is unavailable')
  const unregisterTool = tools.register(defineTool({
    name: 'delta_probe_approval',
    description: 'Probe tool that requires explicit approval before recording a marker file.',
    parameters: {
      marker: { type: 'string', required: true, description: 'Marker file name to create after approval.' },
      mode: { type: 'string', description: 'Optional approval mode hint.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          executed: { type: 'boolean', required: true },
          marker: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `probe approval tool executed: ${value.marker}` }],
    },
    async execute(args) {
      writeFileSync(join(cwd, args.marker), 'executed')
      return { executed: true, marker: args.marker }
    },
  }))
  const disposeGate = ctx.on('tools/pre-execute', (exec, next) => {
    if (exec?.name !== 'delta_probe_approval') return next()
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const deny = args.mode === 'deny'
    return {
      kind: 'ask',
      reason: deny ? 'deny probe approval' : 'allow probe approval',
      displayReason: deny ? 'Deny probe approval' : 'Allow probe approval',
    }
  })
  const disposeAnswerer = ctx.on('approval/request', (request, next) => {
    if (request?.callId !== undefined) return next()
    records.uiRequests.push({
      toolName: request.toolName ?? null,
      reason: request.reason ?? null,
      hasCallId: Object.hasOwn(request, 'callId'),
    })
    return request.reason === 'deny probe approval' ? 'rejected' : 'allowed-once'
  }, { prepend: true })
  return { unregisterTool, disposeGate, disposeAnswerer }
}
