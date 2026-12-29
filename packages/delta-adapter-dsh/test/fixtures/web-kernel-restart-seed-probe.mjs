import { writeResult, waitFor } from './web-kernel-restart-helper.mjs'

export const name = 'delta-web-kernel-restart-seed-probe'
export const inject = ['sessionController']

export function apply(ctx) {
  const resultPath = process.env.DELTA_WEB_KERNEL_SEED_RESULT
  const cwd = process.env.DELTA_WEB_KERNEL_SEED_CWD
  if (!resultPath || !cwd) throw new Error('Web kernel restart seed probe environment is incomplete')
  void (async () => {
    try {
      const controller = ctx.get('sessionController')
      const operations = await waitFor(() => controller.sessionOperations)
      const signal = new AbortController().signal
      const created = await operations.createSession({ cwd })
      const sessionId = created.sessionId
      await operations.submitPrompt({
        sessionId,
        requestId: 'restart-seed-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Restored seed prompt' }],
      }, { kind: 'user', rpcId: 'restart-seed-1' })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId }, signal)
        const page = await operations.historyPage({ address: { kind: 'session', sessionId }, limit: 200 }, signal)
        return !state.running && page.records.some(record => record.event?.type === 'assistant/message'
          && record.event?.data?.message?.content?.some?.(part => part?.type === 'text' && part.text === 'Restored seed reply')) ? state : undefined
      }, 30_000, 'Seed prompt did not finish')
      const blank = await operations.createSession({ cwd })
      const blankId = blank.sessionId
      await operations.renameSession({ sessionId: blankId, title: 'Persisted blank session' })
      let snapshot
      for (let attempt = 0; attempt < 40; attempt++) {
        snapshot = await ctx.get('sessionPersistence')?.stat(blankId)
        if (snapshot) break
        await new Promise(resolveTick => setTimeout(resolveTick, 50))
      }
      writeResult(resultPath, {
        ok: true,
        pid: process.pid,
        sessionId,
        blankId,
        cwd,
        blankPersisted: Boolean(snapshot),
      })
    } catch (error) {
      writeResult(resultPath, { ok: false, pid: process.pid, error: error instanceof Error ? error.stack ?? error.message : String(error) })
    }
  })()
}
