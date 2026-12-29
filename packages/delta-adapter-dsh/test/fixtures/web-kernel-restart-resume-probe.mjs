import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { installApprovalProbe, waitFor, writeResult } from './web-kernel-restart-helper.mjs'

export const name = 'delta-web-kernel-restart-resume-probe'
export const inject = ['sessionController']

export function apply(ctx) {
  const resultPath = process.env.DELTA_WEB_KERNEL_RESUME_RESULT
  const seedPath = process.env.DELTA_WEB_KERNEL_SEED_RESULT
  const cwd = process.env.DELTA_WEB_KERNEL_RESUME_CWD
  if (!resultPath || !seedPath || !cwd) throw new Error('Web kernel restart resume probe environment is incomplete')
  void (async () => {
    try {
      const controller = ctx.get('sessionController')
      const operations = await waitFor(() => controller.sessionOperations)
      const signal = new AbortController().signal
      const seed = JSON.parse(readFileSync(seedPath, 'utf8'))
      if (!seed.ok) throw new Error(`Seed phase failed: ${seed.error}`)
      const records = { uiRequests: [] }
      await installApprovalProbe(ctx, cwd, records)
      const restoredState = await operations.getSession({ sessionId: seed.sessionId }, signal)
      const restoredHistory = await operations.historyPage({ address: { kind: 'session', sessionId: seed.sessionId }, limit: 200 }, signal)
      await operations.projections({ sessionId: seed.sessionId }, signal)
      const seedReplyRestored = restoredHistory.records.some(record => record.event?.type === 'assistant/message'
        && record.event?.data?.message?.content?.some?.(part => part?.type === 'text' && part.text === 'Restored seed reply'))

      const waitForReply = (targetSessionId, text, timeoutMs = 30_000) => waitFor(async () => {
        const state = await operations.getSession({ sessionId: targetSessionId }, signal)
        const page = await operations.historyPage({ address: { kind: 'session', sessionId: targetSessionId }, limit: 500 }, signal)
        return !state.running && page.records.some(record => record.event?.type === 'assistant/message'
          && record.event?.data?.message?.content?.some?.(part => part?.type === 'text' && part.text === text)) ? state : undefined
      }, timeoutMs, `Reply not observed: ${text}`)

      const reused = await operations.createSession({ sessionId: seed.blankId, cwd: seed.cwd })
      const blankReusedSameId = reused.sessionId === seed.blankId
      await operations.submitPrompt({
        sessionId: reused.sessionId,
        requestId: 'blank-persisted-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Blank persisted prompt' }],
      }, { kind: 'user', rpcId: 'blank-persisted-1' })
      await waitForReply(reused.sessionId, 'Blank persisted reply')

      const restoredMarker = 'probe-restored-approval.marker'
      await operations.submitPrompt({
        sessionId: seed.sessionId,
        requestId: 'restored-approval-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Restored approval prompt' }],
      }, { kind: 'user', rpcId: 'restored-approval-1' })
      await waitForReply(seed.sessionId, 'Restored approval reply', 40_000)
      const restoredPage = await operations.historyPage({ address: { kind: 'session', sessionId: seed.sessionId }, limit: 500 }, signal)
      const assistantTexts = restoredPage.records
        .filter(record => record.event?.type === 'assistant/message')
        .flatMap(record => record.event?.data?.message?.content ?? [])
        .filter(part => part?.type === 'text')
        .map(part => part.text)

      writeResult(resultPath, {
        ok: true,
        pid: process.pid,
        seedReplyRestored,
        restoredStateActive: restoredState.active === true,
        blankReusedSameId,
        reusedBlankId: reused.sessionId,
        uiRequests: records.uiRequests,
        restoredMarkerExists: existsSync(join(cwd, restoredMarker)),
        assistantTexts,
      })
    } catch (error) {
      writeResult(resultPath, { ok: false, pid: process.pid, error: error instanceof Error ? error.stack ?? error.message : String(error) })
    }
  })()
}
