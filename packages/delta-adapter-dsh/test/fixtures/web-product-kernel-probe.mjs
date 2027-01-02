import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'delta-web-product-kernel-probe'
export const inject = ['sessionController', 'agentDefaultModel', 'workspaceRegistry']

function writeResult(path, result) {
  const temporary = `${path}.tmp`
  writeFileSync(temporary, JSON.stringify(result))
  renameSync(temporary, path)
}

async function waitFor(predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await new Promise(resolveTick => setTimeout(resolveTick, 50))
  }
  throw new Error('Web product kernel probe timed out')
}

export function apply(ctx) {
  const resultPath = process.env.DELTA_WEB_KERNEL_PROBE_RESULT
  const cwd = process.env.DELTA_WEB_KERNEL_PROBE_CWD
  const imagePath = process.env.DELTA_WEB_KERNEL_PROBE_IMAGE_PATH
  if (!resultPath || !cwd || !imagePath) throw new Error('Web product kernel probe environment is incomplete')
  const imageBase64 = readFileSync(imagePath).toString('base64')

  void (async () => {
    try {
      const controller = ctx.get('sessionController')
      const operations = await waitFor(() => controller.sessionOperations)
      const { DshAcpAdapter } = await import('../../src/index.mjs')
      let rawHistoryReads = 0
      const readWebHistory = DshAcpAdapter.prototype.readWebHistory
      DshAcpAdapter.prototype.readWebHistory = function (...args) {
        rawHistoryReads += 1
        return readWebHistory.apply(this, args)
      }
      let nativeHistoryCalls = 0
      const nativeEvents = controller.historyController.events.bind(controller.historyController)
      controller.historyController.events = (...args) => {
        nativeHistoryCalls += 1
        return nativeEvents(...args)
      }
      const signal = new AbortController().signal

      const runtimeRoot = resolve(dirname(process.argv[1]), '..')
      const runtimeRequire = createRequire(join(runtimeRoot, 'lib', 'bin.js'))
      const { defineTool } = await import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/dsh-tools')).href)
      const tools = ctx.get('tools')
      if (!tools || typeof tools.register !== 'function') throw new Error('DSH tools service is unavailable')
      const uiApprovalRequests = []
      const registeredTool = tools.register(defineTool({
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
      // Simulate the native Web approval answerer; production forwards the same synthetic waterfall to the browser UI.
      const disposeAnswerer = ctx.on('approval/request', (request, next) => {
        if (request?.callId !== undefined) return next()
        uiApprovalRequests.push({
          toolName: request.toolName ?? null,
          reason: request.reason ?? null,
          displayReason: request.displayReason ?? null,
          hasCallId: Object.hasOwn(request, 'callId'),
          hasAgent: Boolean(request.agent),
        })
        return request.reason === 'deny probe approval' ? 'rejected' : 'allowed-once'
      }, { prepend: true })
      void registeredTool
      void disposeGate
      void disposeAnswerer

      const initialList = await operations.listSessions(signal)
      const created = await operations.createSession({ cwd })
      const sessionId = created.sessionId
      const listAfterCreate = await operations.listSessions(signal)
      const stateAfterCreate = await operations.getSession({ sessionId }, signal)
      const historyAfterCreate = await operations.historyPage({ address: { kind: 'session', sessionId }, limit: 50 }, signal)

      const followAbort = new AbortController()
      const followFrames = []
      const followTask = (async () => {
        try {
          for await (const frame of operations.follow({
            address: { kind: 'session', sessionId },
            assistantStream: true,
            limit: 50,
          }, followAbort.signal)) {
            const wireFrame = frame.type === 'assistant-stream' ? frame.frame : undefined
            followFrames.push({
              type: frame.type,
              eventType: frame.event?.type ?? null,
              rpcId: frame.event?.data?.source?.rpcId ?? null,
              assistantChunkType: wireFrame?.chunk?.type ?? null,
              assistantDelta: wireFrame?.chunk?.text ?? wireFrame?.chunk?.delta ?? null,
            })
            if (frame.event?.type === 'turn/end') break
          }
        } catch (error) {
          if (!followAbort.signal.aborted) followFrames.push({ error: String(error) })
        }
      })()

      const accepted = await operations.submitPrompt({
        sessionId,
        requestId: 'probe-prompt-1',
        mode: 'queue',
        clientTimeZone: 'UTC',
        content: [{ type: 'text', text: 'Probe prompt' }],
      }, { kind: 'user', rpcId: 'probe-prompt-1', clientTimeZone: 'UTC' })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId }, signal)
        return state.active && !state.running ? state : undefined
      }, 20_000)
      await Promise.race([followTask, new Promise(resolveTick => setTimeout(resolveTick, 2000))])
      followAbort.abort()
      await followTask

      const page = await operations.historyPage({ address: { kind: 'session', sessionId }, limit: 100 }, signal)
      const records = page.records.map(record => record.event)
      const userMessage = records.find(event => event.type === 'user/message' && event.data?.source?.rpcId === 'probe-prompt-1')
      const assistantMessage = [...records].reverse().find(event => event.type === 'assistant/message')
      const projections = await operations.projections({ sessionId }, signal)
      const projected = await operations.projectHistoryPage({ address: { kind: 'session', sessionId } }, signal)

      const imageSession = await operations.createSession({ cwd })
      const imageSessionId = imageSession.sessionId
      const imageAccepted = await operations.submitPrompt({
        sessionId: imageSessionId,
        requestId: 'probe-image-1',
        mode: 'queue',
        content: [
          { type: 'text', text: 'Image prompt' },
          { type: 'image', mediaType: 'image/png', data: imageBase64, name: 'delta-32.png' },
        ],
      }, { kind: 'user', rpcId: 'probe-image-1' })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId: imageSessionId }, signal)
        const page = await operations.historyPage({ address: { kind: 'session', sessionId: imageSessionId }, limit: 200 }, signal)
        return state.active && !state.running && page.records.some(record => record.event?.type === 'assistant/message'
          && record.event?.data?.message?.content?.some?.(part => part?.type === 'text' && part.text === 'Image reply'))
      }, 20_000)
      const imagePage = await operations.historyPage({ address: { kind: 'session', sessionId: imageSessionId }, limit: 200 }, signal)
      const imageRecords = imagePage.records.map(record => record.event)
      const historyPageParity = []
      for (const window of [
        { maxMessages: 1 },
        { throughSeq: imagePage.cursor - 1, maxMessages: 50 },
        { beforeSeq: imagePage.cursor, maxMessages: 2 },
        { maxMessages: 50, turnWindow: { minMessages: 1, minTurns: 2 } },
      ]) {
        const request = { address: { kind: 'session', sessionId }, ...window }
        const nativeCallsBeforeReference = nativeHistoryCalls
        const nativePage = await controller.historyController.events(request, signal)
        assert.equal(nativeHistoryCalls, nativeCallsBeforeReference + 1)
        const nativeCallsBeforeRoute = nativeHistoryCalls
        const rawReadsBeforeRoute = rawHistoryReads
        const routedPage = await operations.historyPage(request, signal)
        assert.equal(nativeHistoryCalls, nativeCallsBeforeRoute, `historyPage used the native fallback for ${JSON.stringify(window)}`)
        assert.equal(rawHistoryReads, rawReadsBeforeRoute + 1, `historyPage did not use ACP for ${JSON.stringify(window)}`)
        assert.deepEqual(routedPage, nativePage, `ACP Web history page differed for ${JSON.stringify(window)}`)
        historyPageParity.push({ cursor: routedPage.cursor, hasMore: routedPage.hasMore, records: routedPage.records.length })
      }
      const imageUserMessage = imageRecords.find(event => event.type === 'user/message' && event.data?.source?.rpcId === 'probe-image-1')
      const imagePart = imageUserMessage?.data?.content?.find(part => part.type === 'image')
      const imageRef = imagePart?.attachment
      const attachmentRead = imageRef ? await operations.getAttachment({ sessionId: imageSessionId, attachment: imageRef }) : null
      const image = {
        accepted: imageAccepted.accepted,
        userHasImage: Boolean(imagePart),
        partKeys: imagePart ? Object.keys(imagePart) : [],
        hasAttachmentRef: Boolean(imageRef?.attachmentId),
        attachmentId: imageRef?.attachmentId ?? null,
        readOk: Boolean(attachmentRead?.data),
        storedDataMatches: attachmentRead?.data === imageBase64,
        storedRefMatches: Boolean(imageRef?.attachmentId) && attachmentRead?.attachment?.attachmentId === imageRef.attachmentId,
        storedBytes: typeof attachmentRead?.data === 'string' ? Buffer.from(attachmentRead.data, 'base64').length : 0,
      }

      const selected = await operations.selectModel({ sessionId, provider: 'delta-local', model: 'delta-alternate' })
      const defaultAfterSelect = ctx.get('agentDefaultModel').currentSelection()
      const second = await operations.createSession({ cwd })
      const secondId = second.sessionId
      const acceptedSecond = await operations.submitPrompt({
        sessionId: secondId,
        requestId: 'probe-prompt-2',
        mode: 'queue',
        content: [{ type: 'text', text: 'Second session prompt' }],
      }, { kind: 'user', rpcId: 'probe-prompt-2' })
      await waitFor(async () => {
        const page = await operations.historyPage({ address: { kind: 'session', sessionId: secondId }, limit: 100 }, signal)
        return page.records.some(record => record.event?.type === 'assistant/message'
          && record.event?.data?.message?.content?.some?.(part => part?.type === 'text' && part.text === 'Alternate session reply'))
      }, 20_000)

      const acceptedCancel = await operations.submitPrompt({
        sessionId: secondId,
        requestId: 'probe-prompt-cancel',
        mode: 'queue',
        content: [{ type: 'text', text: 'Hold for cancel' }],
      }, { kind: 'user', rpcId: 'probe-prompt-cancel' })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId: secondId }, signal)
        return state.running ? state : undefined
      }, 20_000)
      const cancelAck = await operations.cancel({ sessionId: secondId })
      const cancelledState = await waitFor(async () => {
        const state = await operations.getSession({ sessionId: secondId }, signal)
        return !state.running ? state : undefined
      }, 20_000)
      const pageAfterCancel = await operations.historyPage({ address: { kind: 'session', sessionId: secondId }, limit: 100 }, signal)
      const cancelRecords = pageAfterCancel.records.map(record => record.event)
      const cancelTurnEnd = [...cancelRecords].reverse().find(event => event.type === 'turn/end')

      const third = await operations.createSession({ cwd })
      const thirdId = third.sessionId
      const queueHold = await operations.submitPrompt({
        sessionId: thirdId,
        requestId: 'queue-hold',
        mode: 'queue',
        content: [{ type: 'text', text: 'Hold for queue' }],
      }, { kind: 'user', rpcId: 'queue-hold' })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId: thirdId }, signal)
        return state.running && state.queue.length === 0 ? state : undefined
      }, 20_000)
      const queueRemoveSubmit = await operations.submitPrompt({
        sessionId: thirdId,
        requestId: 'queue-remove-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Queue remove target' }],
      }, { kind: 'user', rpcId: 'queue-remove-1' })
      const stateWithRemovable = await waitFor(async () => {
        const state = await operations.getSession({ sessionId: thirdId }, signal)
        return state.queue.some(item => item.rpcId === 'queue-remove-1') ? state : undefined
      }, 20_000)
      const removeItemId = stateWithRemovable.queue.find(item => item.rpcId === 'queue-remove-1').id
      const removeAck = await operations.updateQueue({
        sessionId: thirdId,
        itemId: removeItemId,
        action: { kind: 'remove' },
      })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId: thirdId }, signal)
        return !state.queue.some(item => item.rpcId === 'queue-remove-1') ? state : undefined
      }, 20_000)

      const queueEditSubmit = await operations.submitPrompt({
        sessionId: thirdId,
        requestId: 'queue-edit-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Queue edit target' }],
      }, { kind: 'user', rpcId: 'queue-edit-1' })
      const stateWithEditable = await waitFor(async () => {
        const state = await operations.getSession({ sessionId: thirdId }, signal)
        return state.queue.some(item => item.rpcId === 'queue-edit-1') ? state : undefined
      }, 20_000)
      const editItemId = stateWithEditable.queue.find(item => item.rpcId === 'queue-edit-1').id
      const editAck = await operations.updateQueue({
        sessionId: thirdId,
        itemId: editItemId,
        action: { kind: 'edit', content: [{ type: 'text', text: 'Queue edited final' }] },
      })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId: thirdId }, signal)
        const item = state.queue.find(entry => entry.rpcId === 'queue-edit-1')
        return item?.content?.some(part => part.type === 'text' && part.text === 'Queue edited final') ? state : undefined
      }, 20_000)

      const renameResult = await operations.renameSession({ sessionId: thirdId, title: 'Renamed ACP session' })
      let renameInvalidCode = null
      try {
        await operations.renameSession({ sessionId: thirdId, title: '   ' })
      } catch (error) {
        renameInvalidCode = error?.code ?? null
      }
      const projectionsAfterRename = await operations.projections({ sessionId: thirdId }, signal)
      const stateBeforeQueueCancel = await operations.getSession({ sessionId: thirdId }, signal)
      const queueCancelAck = await operations.cancel({ sessionId: thirdId })
      const stateAfterQueueCancel = await waitFor(async () => {
        const state = await operations.getSession({ sessionId: thirdId }, signal)
        return !state.running ? state : undefined
      }, 20_000)
      const cancelledPrompt = stateAfterQueueCancel.queue.find(item => item.rpcId === 'queue-hold')
      const cancelledPromptRemoveAck = cancelledPrompt
        ? await operations.updateQueue({ sessionId: thirdId, itemId: cancelledPrompt.id, action: { kind: 'remove' } })
        : null
      const readQueueOutcome = async () => {
        const result = await operations.historyPage({ address: { kind: 'session', sessionId: thirdId }, limit: 200 }, signal)
        const records = result.records.map(record => record.event)
        const user = records.find(event => event.type === 'user/message' && event.data?.source?.rpcId === 'queue-edit-1')
        const assistant = [...records].reverse().find(event => event.type === 'assistant/message'
          && event.data?.message?.content?.some?.(part => part?.type === 'text' && part.text === 'Queued reply'))
        return {
          userId: user?.data?.id ?? null,
          userText: user?.data?.content?.find(part => part.type === 'text')?.text ?? null,
          assistantText: assistant?.data?.message?.content?.find(part => part.type === 'text')?.text ?? null,
        }
      }
      let queueOutcome = await readQueueOutcome()
      let resumeQueueAck = null
      for (let attempt = 0; attempt < 60 && (!queueOutcome.userId || !queueOutcome.assistantText); attempt++) {
        await new Promise(resolveTick => setTimeout(resolveTick, 50))
        queueOutcome = await readQueueOutcome()
      }
      const queuedAutoResumed = Boolean(queueOutcome.userId && queueOutcome.assistantText)
      if (!queuedAutoResumed) {
        resumeQueueAck = await operations.resumeQueue({ sessionId: thirdId })
        for (let attempt = 0; attempt < 100 && (!queueOutcome.userId || !queueOutcome.assistantText); attempt++) {
          await new Promise(resolveTick => setTimeout(resolveTick, 50))
          queueOutcome = await readQueueOutcome()
        }
      }
      const stateAfterResume = await operations.getSession({ sessionId: thirdId }, signal)

      const presets = ctx.get('agentPresets')
      const defaultPreset = typeof presets?.resolve === 'function' ? (await presets.resolve(void 0))?.id ?? null : null
      const presetRequested = defaultPreset ?? 'standard'
      const presetSession = await operations.createSession({ cwd, agentPreset: presetRequested })
      const presetSessionId = presetSession.sessionId
      let invalidPresetCode = null
      try {
        await operations.createSession({ cwd, agentPreset: '__delta_unknown_preset__' })
      } catch (error) {
        invalidPresetCode = error?.code ?? null
      }
      const waitForSessionReply = (targetSessionId, text, timeoutMs = 30_000) => waitFor(async () => {
        const state = await operations.getSession({ sessionId: targetSessionId }, signal)
        const page = await operations.historyPage({ address: { kind: 'session', sessionId: targetSessionId }, limit: 500 }, signal)
        return !state.running && page.records.some(record => record.event?.type === 'assistant/message'
          && record.event?.data?.message?.content?.some?.(part => part?.type === 'text' && part.text === text)) ? state : undefined
      }, timeoutMs)
      await operations.submitPrompt({
        sessionId: presetSessionId,
        requestId: 'preset-prompt-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Preset session prompt' }],
      }, { kind: 'user', rpcId: 'preset-prompt-1' })
      await waitForSessionReply(presetSessionId, 'Preset session reply')

      const blankSession = await operations.createSession({ cwd })
      const blankSessionId = blankSession.sessionId
      const reusedBlank = await operations.createSession({ sessionId: blankSessionId, cwd })
      const reusedBlankSameId = reusedBlank.sessionId === blankSessionId
      await operations.submitPrompt({
        sessionId: reusedBlank.sessionId,
        requestId: 'blank-reuse-prompt-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Blank reused prompt' }],
      }, { kind: 'user', rpcId: 'blank-reuse-prompt-1' })
      await waitForSessionReply(reusedBlank.sessionId, 'Blank reused reply')
      const busySession = await operations.createSession({ cwd })
      const busySessionId = busySession.sessionId
      await operations.submitPrompt({
        sessionId: busySessionId,
        requestId: 'busy-reuse-hold',
        mode: 'queue',
        content: [{ type: 'text', text: 'Hold for busy reuse' }],
      }, { kind: 'user', rpcId: 'busy-reuse-hold' })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId: busySessionId }, signal)
        return state.running ? state : undefined
      }, 20_000)
      const duringBusy = await operations.createSession({ sessionId: busySessionId, cwd })
      const busyRejectedReuse = duringBusy.sessionId !== busySessionId
      await operations.cancel({ sessionId: busySessionId })
      await waitFor(async () => {
        const state = await operations.getSession({ sessionId: busySessionId }, signal)
        return !state.running ? state : undefined
      }, 20_000)
      const raceBlank = await operations.createSession({ cwd })
      const raceBlankId = raceBlank.sessionId
      const [raceA, raceB] = await Promise.all([
        operations.createSession({ sessionId: raceBlankId, cwd }),
        operations.createSession({ sessionId: raceBlankId, cwd }),
      ])
      const concurrentBothSucceeded = typeof raceA.sessionId === 'string' && typeof raceB.sessionId === 'string'
      const concurrentKeptNamedId = raceA.sessionId === raceBlankId || raceB.sessionId === raceBlankId
      const createExtended = {
        defaultPreset,
        preset: {
          requested: presetRequested,
          returned: presetSession.agentPreset ?? null,
          sessionId: presetSessionId,
          invalidPresetCode,
        },
        blank: {
          originalId: blankSessionId,
          returnedId: reusedBlank.sessionId,
          reusedSameId: reusedBlankSameId,
        },
        busyReuse: {
          returnedId: duringBusy.sessionId,
          rejectedReuse: busyRejectedReuse,
        },
        concurrent: {
          namedId: raceBlankId,
          firstId: raceA.sessionId,
          secondId: raceB.sessionId,
          bothSucceeded: concurrentBothSucceeded,
          keptNamedId: concurrentKeptNamedId,
        },
      }

      const approvalSession = await operations.createSession({ cwd })
      const approvalSessionId = approvalSession.sessionId
      const allowMarker = 'probe-approval-allow.marker'
      const denyMarker = 'probe-approval-deny.marker'
      const waitForReply = (text) => waitForSessionReply(approvalSessionId, text)
      await operations.submitPrompt({
        sessionId: approvalSessionId,
        requestId: 'approval-allow-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Approval allow prompt' }],
      }, { kind: 'user', rpcId: 'approval-allow-1' })
      await waitForReply('Approval allow reply')
      await operations.submitPrompt({
        sessionId: approvalSessionId,
        requestId: 'approval-deny-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'Approval deny prompt' }],
      }, { kind: 'user', rpcId: 'approval-deny-1' })
      await waitForReply('Approval deny reply')
      const approvalPage = await operations.historyPage({ address: { kind: 'session', sessionId: approvalSessionId }, limit: 500 }, signal)
      const approvalEvents = approvalPage.records.map(record => record.event)
      const approval = {
        sessionId: approvalSessionId,
        presented: uiApprovalRequests,
        allowMarkerExists: existsSync(join(cwd, allowMarker)),
        denyMarkerExists: existsSync(join(cwd, denyMarker)),
        toolCalls: approvalEvents.filter(event => event.type === 'tool/call').length,
        toolResults: approvalEvents.filter(event => event.type === 'tool/result').length,
        auditEvents: approvalEvents.filter(event => event.type === 'approval/asked' || event.type === 'approval/decided').length,
      }

      const mcpSession = await operations.createSession({ cwd, agentPreset: 'mcp-fixture' })
      const mcpAccepted = await operations.submitPrompt({
        sessionId: mcpSession.sessionId, requestId: 'mcp-preset-1', mode: 'queue',
        content: [{ type: 'text', text: 'MCP preset prompt' }],
      }, { kind: 'user', rpcId: 'mcp-preset-1' })
      await waitForSessionReply(mcpSession.sessionId, 'MCP preset reply')
      const mcpPage = await operations.historyPage({ address: { kind: 'session', sessionId: mcpSession.sessionId }, limit: 100 }, signal)
      const defaultSession = await operations.createSession({ cwd })
      const defaultAccepted = await operations.submitPrompt({
        sessionId: defaultSession.sessionId, requestId: 'mcp-default-1', mode: 'queue',
        content: [{ type: 'text', text: 'MCP default prompt' }],
      }, { kind: 'user', rpcId: 'mcp-default-1' })
      await waitForSessionReply(defaultSession.sessionId, 'MCP default reply')
      const mcp = {
        preset: mcpSession.agentPreset,
        accepted: mcpAccepted.accepted,
        defaultAccepted: defaultAccepted.accepted,
        historyHasToolResult: mcpPage.records.some(record => record.event?.type === 'tool/result'
          && JSON.stringify(record.event).includes('MCP echo: delta-proof')),
      }

      writeResult(resultPath, {
        ok: true,
        mcp,
        pid: process.pid,
        initialListCount: initialList.length,
        created,
        listCount: listAfterCreate.length,
        inList: listAfterCreate.some(item => item.sessionId === sessionId),
        stateAfterCreate,
        historyAfterCreate: { cursor: historyAfterCreate.cursor, hasMore: historyAfterCreate.hasMore, records: historyAfterCreate.records.length },
        historyPageParity,
        rawHistoryReads,
        accepted,
        userRpcId: userMessage?.data?.source?.rpcId ?? null,
        assistantText: assistantMessage?.data?.message?.content?.find(part => part.type === 'text')?.text ?? null,
        followFrames,
        projections: projections && typeof projections === 'object' ? { kind: projections.kind, keys: Object.keys(projections.values ?? {}) } : null,
        projected: projected.events.map(event => ({ type: event.type, role: event.payload.role ?? null, text: event.payload.content?.[0]?.text ?? null })),
        image,
        selected,
        defaultAfterSelect,
        second: { sessionId: secondId, accepted: acceptedSecond },
        cancel: { accepted: acceptedCancel, ack: cancelAck, state: cancelledState, turnEndReason: cancelTurnEnd?.data?.reason?.kind ?? null },
        rename: {
          result: renameResult,
          invalidCode: renameInvalidCode,
          projectionTitle: projectionsAfterRename?.values?.title ?? null,
        },
        queue: {
          holdAccepted: queueHold.accepted,
          removeSubmitAccepted: queueRemoveSubmit.accepted,
          removeAck,
          editSubmitAccepted: queueEditSubmit.accepted,
          editAck,
          queueCancelAck,
          cancelledPromptRemoveAck,
          stateBeforeCancelQueue: stateBeforeQueueCancel.queue.map(item => ({ rpcId: item.rpcId, placement: item.placement, text: item.content?.[0]?.text })),
          stateAfterCancelRunning: stateAfterQueueCancel.running,
          stateAfterCancelQueue: stateAfterQueueCancel.queue.map(item => ({ rpcId: item.rpcId, placement: item.placement, text: item.content?.[0]?.text })),
          afterResume: { running: stateAfterResume.running, queue: stateAfterResume.queue.map(item => item.rpcId ?? null) },
          resumeQueueAck,
          autoResumed: queuedAutoResumed,
          outcome: queueOutcome,
        },
        createExtended,
        approval,
      })
    } catch (error) {
      writeResult(resultPath, { ok: false, pid: process.pid, error: error instanceof Error ? error.stack ?? error.message : String(error) })
    }
  })()
}
