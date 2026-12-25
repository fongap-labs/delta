/**
 * P4 §27.6 direct bidirectional permission matrix (keyless).
 * Exercises the real ToolExecutionPipeline with opposite product-policy and
 * engine-side refusal decisions on the same tool invocation.
 */
import { Context } from '../../vendor/cordis/lib/index.js'
import { brandString } from '../../packages/util/brand/lib/index.js'
import ToolRuntime, { defineTool } from '../../packages/core/tools/lib/index.js'
import { ToolExecutionPipeline } from '../../packages/core/tools/lib/pipeline.js'
import { executeToolBatch } from '../../packages/core/tools/src/batch.ts'
import * as NativeToolExecutor from '../../packages/core/tool-executor-native/lib/index.js'
import SessionProjectionRegistry from '../../packages/session/session-projection/lib/index.js'
import SystemPrompt from '../../packages/core/system-prompt/lib/index.js'

async function setup() {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  return ctx
}

async function runCase({ label, deltaDeny, dshDeny }) {
  const ctx = await setup()
  let bodyCalls = 0
  ctx.tools.register(defineTool({
    name: 'cross-probe',
    description: 'permission cross-matrix probe',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      bodyCalls += 1
      return 'executed'
    },
  }))
  if (deltaDeny) {
    ctx.on('tools/pre-execute', async () => ({ kind: 'deny', reason: 'Delta product policy denied' }))
  }
  const source = dshDeny ? { reject: () => new Error('DSH engine denied') } : {}
  const pipeline = new ToolExecutionPipeline(ctx, source)
  try {
    const batch = await executeToolBatch({
      calls: [{ id: brandString('matrix-call'), name: 'cross-probe', arguments: '{}' }],
      signal: new AbortController().signal,
    }, pipeline, () => 1)
    const entry = batch.results[0]
    const result = entry.result
    const denied = result.isError === true
    const expected = deltaDeny || dshDeny ? denied : !denied
    if (!expected) throw new Error(`${label}: unexpected result ${JSON.stringify(result)}`)
    console.log(`permission-cross-matrix: ${label}: denied=${denied}, bodyCalls=${bodyCalls}`)
    if ((deltaDeny || dshDeny) && bodyCalls !== 0) throw new Error(`${label}: denied call executed tool body`)
    if (!deltaDeny && !dshDeny && bodyCalls !== 1) throw new Error(`${label}: allowed call did not execute tool body`)
  } finally {
    await ctx.fiber.dispose()
  }
}

await runCase({ label: 'Delta deny + DSH allow', deltaDeny: true, dshDeny: false })
await runCase({ label: 'Delta allow + DSH deny', deltaDeny: false, dshDeny: true })
await runCase({ label: 'Delta allow + DSH allow (control)', deltaDeny: false, dshDeny: false })
console.log('permission-cross-matrix ok')
