import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { webCreateEdits } from './acp-web-create-edits.mjs'

const read = file => readFileSync(file, 'utf8')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const version = JSON.parse(read('engine/lock.json')).engine.version
const folder = join('engine', 'dsh-patches', version)
const manifestPath = join(folder, 'manifest.json')
const manifest = JSON.parse(read(manifestPath))
const target = '@deepseek-ai/dsh-acp'
const file = '06-acp-persisted-history.json'
const input = process.argv[2]
if (!input) throw new Error('Expected the original locked install root')
const original = read(join(input, 'node_modules', target, 'lib/index.js'))
const previous = manifest.patches.find(entry => entry.file === file)
if (previous && hash(original) !== JSON.parse(read(join(folder, file))).files[0].baseline_sha256) {
  throw new Error('ACP server changed; review the new baseline before rebasing')
}

const edits = [
  {
    "find": "\t\tcancel(params) {\n\t\t\tsessions.get(brandString(params.sessionId))?.cancel();\n\t\t\treturn Promise.resolve();\n\t\t}\n\t};",
    "replace": "\t\tcancel(params) {\n\t\t\tsessions.get(brandString(params.sessionId))?.cancel();\n\t\t\treturn Promise.resolve();\n\t\t},\n\t\tasync sessionHistory(params, signal) {\n\t\t\tassertOpen();\n\t\t\tif (!params || typeof params.sessionId !== \"string\" || params.sessionId.length === 0) throw invalidParams(\"sessionId is required\");\n\t\t\tconst sessionId = brandString(params.sessionId);\n\t\t\tconst offset = params.afterSeq === void 0 ? 0 : params.afterSeq;\n\t\t\tconst limit = params.limit === void 0 ? 200 : params.limit;\n\t\t\tif (!Number.isSafeInteger(offset) || offset < 0) throw invalidParams(\"afterSeq must be a non-negative integer\");\n\t\t\tif (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw invalidParams(\"limit must be between 1 and 1000\");\n\t\t\tconst snapshot = await persistence.stat(sessionId, { signal });\n\t\t\tif (snapshot === void 0 || snapshot.header.origin === \"subagent\") throw invalidParams(`session is not readable: ${sessionId}`);\n\t\t\tconst handle = await persistence.open(sessionId, \"read\", { signal });\n\t\t\ttry {\n\t\t\t\tconst read = await handle.read(offset, limit, { signal });\n\t\t\t\tconst allowed = /* @__PURE__ */ new Set([\"assistant/message\", \"tool/call\", \"tool/result\", \"turn/start\", \"turn/end\"]);\n\t\t\t\tconst events = read.events.filter((event) => event.type === \"user/message\" ? event.data?.source?.kind === \"user\" : allowed.has(event.type)).map((event) => ({\n\t\t\t\t\ttype: event.type,\n\t\t\t\t\tseq: event.seq,\n\t\t\t\t\ttime: event.time,\n\t\t\t\t\tdata: event.data\n\t\t\t\t}));\n\t\t\t\treturn {\n\t\t\t\t\tsessionId,\n\t\t\t\t\theader: {\n\t\t\t\t\t\tid: snapshot.header.id,\n\t\t\t\t\t\tcwd: snapshot.header.cwd,\n\t\t\t\t\t\tcreatedAt: snapshot.header.createdAt\n\t\t\t\t\t},\n\t\t\t\t\tevents,\n\t\t\t\t\tnextSeq: read.events.length === limit ? offset + read.events.length : null\n\t\t\t\t};\n\t\t\t} finally {\n\t\t\t\tawait handle.close();\n\t\t\t}\n\t\t}\n\t};"
  },
  {
    "find": ".connect(stream);",
    "replace": ".onRequest(\"delta/session/history\", (params) => params, ({ params, signal }) => implementation.sessionHistory(params, signal)).connect(stream);"
  },
  {
    "find": "\tctx.on(\"agent/inbox/claimed\", ({ agent, message, turn }) => {",
    "replace": "\tlet deltaLive = false;\n\tctx.on(\"agent/assistant-stream\", ({ agent, frame }) => {\n\t\tif (!deltaLive || closed || frame.type !== \"chunk\" || frame.chunk.type !== \"text-delta\") return;\n\t\tconst record = ownedRecord(agent);\n\t\tconst turn = record?.inflight;\n\t\tconst text = frame.chunk.text;\n\t\tif (!turn || turn.turn === void 0 || turn.admissionController.signal.aborted || typeof text !== \"string\" || !text) return;\n\t\tif (!Number.isSafeInteger(frame.revision) || frame.revision <= (record.deltaRevision ?? 0)) return;\n\t\trecord.deltaRevision = frame.revision;\n\t\tconst params = { sessionId: agent.session.id, seq: frame.revision, text };\n\t\trecord.outputTail = record.outputTail.then(() => {\n\t\t\tif (!turn.admissionController.signal.aborted) return conn.notify(\"delta/session/text\", params);\n\t\t}).catch(() => { turn.outputError ??= new Error(\"Delta text delivery failed\"); });\n\t});\n\tctx.on(\"agent/inbox/claimed\", ({ agent, message, turn }) => {"
  },
  {
    "find": ".connect(stream);",
    "replace": ".onRequest(\"delta/session/live\", (params) => params, ({ params }) => {\n\t\tif (params?.version !== 1) throw invalidParams(\"Unsupported Delta stream version\");\n\t\tdeltaLive = true;\n\t\treturn { version: 1, steerVersion: 1 };\n\t}).onRequest(\"delta/session/steer\", (params) => params, ({ params, signal }) => {\n\t\tif (!deltaLive || closed || signal?.aborted || params?.version !== 1 ||\n\t\t\t[params.sessionId, params.runId, params.requestId, params.text].some(value => typeof value !== \"string\" || !value.trim())) throw invalidParams(\"Invalid Delta steer request\");\n\t\tconst record = requireSession(params.sessionId);\n\t\tconst turn = record.inflight;\n\t\tconst agent = record.agent;\n\t\tif (!turn || turn.deltaRun !== params.runId || turn.turn === void 0 || turn.endReason !== void 0 ||\n\t\t\tturn.agentError || record.closing || turn.admissionController.signal.aborted ||\n\t\t\tagent.status !== \"running\" || agent.phase?.abort?.signal.aborted !== false || ownedRecord(agent) !== record) throw invalidParams(\"No matching active Delta turn\");\n\t\tconst previous = turn.deltaSteers.get(params.requestId);\n\t\tif (previous !== undefined && previous !== params.text) throw invalidParams(\"Steer request payload changed\");\n\t\tif (previous === undefined) {\n\t\t\tif (turn.deltaSteers.size >= 16) throw invalidParams(\"Steer limit reached\");\n\t\t\tagent.steer(createUserMessage({ content: [{ type: \"text\", text: params.text }], source: { kind: \"user\" } }));\n\t\t\tturn.deltaSteers.set(params.requestId, params.text);\n\t\t}\n\t\treturn { accepted: true, sessionId: params.sessionId, runId: params.runId, requestId: params.requestId };\n\t}).connect(stream);"
  },
  {
    "find": "\t\t\tresolve: completion.resolve,",
    "replace": "\t\t\tdeltaRun: params._meta?.[\"delta/runId\"],\n\t\t\tdeltaSteers: new Map(),\n\t\t\tresolve: completion.resolve,"
  },
  {
    "find": "async function composeAgent(agentCtx, options) {\n\tinstallModelSelection(agentCtx);\n\tawait mountAcpMcpServers(agentCtx, options.mcpServers, options.cwd);\n}",
    "replace": "async function composeAgent(agentCtx, options) {\n\tinstallModelSelection(agentCtx);\n\tif (options.agentPreset !== void 0) {\n\t\tconst presets = agentCtx.get(\"agentPresets\");\n\t\tif (presets !== void 0) await presets.mount(agentCtx, options.agentPreset);\n\t}\n\tawait mountAcpMcpServers(agentCtx, options.mcpServers, options.cwd);\n}"
  },
  {
    "find": "\tconstructor(ctx, handle, notify) {\n\t\tthis.ctx = ctx;\n\t\tthis.notify = notify;\n\t\tthis.agent = handle.agent;\n\t\tthis.modelControl = new AcpModelControl(ctx.llm, handle.agent.model);\n\t\tthis.disposeAgent = () => handle.dispose();\n\t}",
    "replace": "\tconstructor(ctx, handle, notify, webCompatibility = false) {\n\t\tthis.ctx = ctx;\n\t\tthis.notify = notify;\n\t\tthis.agent = handle.agent;\n\t\tthis.modelControl = new AcpModelControl(ctx.llm, handle.agent.model);\n\t\tthis.disposeAgent = () => handle.dispose();\n\t\tthis.webCompatibility = webCompatibility === true;\n\t}"
  },
  {
    "find": "\t\treturn new AcpSession(ctx, await ctx.agents.create({\n\t\t\tsessionId: options.sessionId,\n\t\t\tmeta: { cwd },\n\t\t\tagentOptions: options.agentOptions,\n\t\t\tsignal: options.signal,\n\t\t\tsetup: (agentCtx) => composeAgent(agentCtx, options)\n\t\t}), options.notify);",
    "replace": "\t\treturn new AcpSession(ctx, await ctx.agents.create({\n\t\t\tsessionId: options.sessionId,\n\t\t\tmeta: {\n\t\t\t\tcwd,\n\t\t\t\t...options.agentPreset === void 0 ? {} : { agentPreset: options.agentPreset }\n\t\t\t},\n\t\t\tagentOptions: options.agentOptions,\n\t\t\tsignal: options.signal,\n\t\t\tsetup: (agentCtx) => composeAgent(agentCtx, options)\n\t\t}), options.notify, options.webCompatibility === true);"
  },
  {
    "find": "\t\treturn new AcpSession(ctx, await ctx.agents.resume({\n\t\t\tresumeSessionId: options.sessionId,\n\t\t\tagentOptions: options.agentOptions,\n\t\t\tsignal: options.signal,\n\t\t\tsetup: (agentCtx) => composeAgent(agentCtx, options)\n\t\t}), options.notify);",
    "replace": "\t\treturn new AcpSession(ctx, await ctx.agents.resume({\n\t\t\tresumeSessionId: options.sessionId,\n\t\t\tagentOptions: options.agentOptions,\n\t\t\tsignal: options.signal,\n\t\t\tsetup: (agentCtx) => composeAgent(agentCtx, options)\n\t\t}), options.notify, options.webCompatibility === true);"
  },
  {
    "find": "\t\t\t\tconst message = createUserMessage({\n\t\t\t\t\tcontent,\n\t\t\t\t\tsource: { kind: \"user\" }\n\t\t\t\t});",
    "replace": "\t\t\t\tlet source = { kind: \"user\" };\n\t\t\t\tconst webPrompt = this.webCompatibility === true ? params._meta?.[\"delta/webPrompt\"] : void 0;\n\t\t\t\tif (webPrompt !== null && typeof webPrompt === \"object\" && !Array.isArray(webPrompt)) {\n\t\t\t\t\tconst requestId = typeof webPrompt.requestId === \"string\" && webPrompt.requestId.length > 0 ? webPrompt.requestId : void 0;\n\t\t\t\t\tif (requestId !== void 0) source = {\n\t\t\t\t\t\tkind: \"user\",\n\t\t\t\t\t\trpcId: brandString(requestId),\n\t\t\t\t\t\t...typeof webPrompt.clientTimeZone === \"string\" ? { clientTimeZone: webPrompt.clientTimeZone } : {},\n\t\t\t\t\t\t...webPrompt.principal !== null && typeof webPrompt.principal === \"object\" && !Array.isArray(webPrompt.principal) ? { principal: webPrompt.principal } : {}\n\t\t\t\t\t};\n\t\t\t\t}\n\t\t\t\tconst message = createUserMessage({\n\t\t\t\t\tcontent,\n\t\t\t\t\tsource\n\t\t\t\t});"
  },
  {
    "find": "\t\tasync newSession(params, signal) {\n\t\t\tassertOpen();\n\t\t\tvalidateWorkspaceParams(params);\n\t\t\tconst sessionId = brandString(randomUUID());\n\t\t\tlet record;\n\t\t\ttry {\n\t\t\t\trecord = await AcpSession.create(ctx, {\n\t\t\t\t\tsessionId,\n\t\t\t\t\tcwd: params.cwd,\n\t\t\t\t\tmcpServers: params.mcpServers,\n\t\t\t\t\tagentOptions: agentOptions(config),\n\t\t\t\t\tsignal,\n\t\t\t\t\tnotify\n\t\t\t\t});",
    "replace": "\t\tasync newSession(params, signal) {\n\t\t\tassertOpen();\n\t\t\tvalidateWorkspaceParams(params);\n\t\t\tconst sessionId = brandString(randomUUID());\n\t\t\tlet agentPreset;\n\t\t\tif (config.webCompatibility === true) {\n\t\t\t\tconst presets = ctx.get(\"agentPresets\");\n\t\t\t\tif (presets !== void 0) {\n\t\t\t\t\ttry { agentPreset = (await presets.resolve(void 0)).id; }\n\t\t\t\t\tcatch (error) { throw invalidParams(error instanceof Error ? error.message : \"No default agent preset is configured\"); }\n\t\t\t\t}\n\t\t\t}\n\t\t\tlet record;\n\t\t\ttry {\n\t\t\t\trecord = await AcpSession.create(ctx, {\n\t\t\t\t\tsessionId,\n\t\t\t\t\tcwd: params.cwd,\n\t\t\t\t\tmcpServers: params.mcpServers,\n\t\t\t\t\tagentOptions: agentOptions(config),\n\t\t\t\t\tsignal,\n\t\t\t\t\tnotify,\n\t\t\t\t\tagentPreset,\n\t\t\t\t\twebCompatibility: config.webCompatibility === true\n\t\t\t\t});"
  },
  {
    "find": "\tctx.on(\"approval/request\", (request, next) => {\n\t\tconst record = ownedRecord(request.agent);\n\t\tif (record === void 0 || request.callId === void 0) return next();",
    "replace": "\tctx.on(\"approval/request\", (request, next) => {\n\t\tconst record = ownedRecord(request.agent);\n\t\tif (config.externalApprovals === true || record === void 0 || request.callId === void 0) return next();"
  },
  {
    "find": "\t\t\tconst params = {\n\t\t\t\tsessionId: record.agent.session.id,\n\t\t\t\ttoolCall: { toolCallId: callId },\n\t\t\t\toptions: [{",
    "replace": "\t\t\tconst params = {\n\t\t\t\tsessionId: record.agent.session.id,\n\t\t\t\ttoolCall: { toolCallId: callId, ...typeof request.toolName === \"string\" && request.toolName.length > 0 ? { title: request.toolName } : {} },\n\t\t\t\t...(typeof request.reason === \"string\" || typeof request.displayReason === \"string\") ? { _meta: { ...typeof request.reason === \"string\" ? { \"delta/reason\": request.reason } : {}, ...typeof request.displayReason === \"string\" ? { \"delta/displayReason\": request.displayReason } : {} } } : {},\n\t\t\t\toptions: [{"
  },
  {
    "find": "\t\t});\n\t});\n\tconst implementation = {",
    "replace": "\t\t});\n\t}, { prepend: true });\n\tconst implementation = {"
  },
  {
    "find": "\t\tasync setSessionConfigOption(params, signal) {\n\t\t\tassertOpen();\n\t\t\tconst record = requireSession(brandString(params.sessionId));\n\t\t\ttry {\n\t\t\t\treturn { configOptions: await record.setConfig(params.configId, params.value, signal) };\n\t\t\t} catch (error) {\n\t\t\t\tif (error instanceof AcpModelConfigError) throw invalidParams(error.message);\n\t\t\t\tthrow error;\n\t\t\t}\n\t\t},",
    "replace": "\t\tasync setSessionConfigOption(params, signal) {\n\t\t\tassertOpen();\n\t\t\tconst record = requireSession(brandString(params.sessionId));\n\t\t\ttry {\n\t\t\t\tconst configOptions = await record.setConfig(params.configId, params.value, signal);\n\t\t\t\tif (config.persistDefaultModel === true) {\n\t\t\t\t\tconst selection = record.agent.model.current();\n\t\t\t\t\tif (selection !== void 0) {\n\t\t\t\t\t\ttry { await ctx.get(\"agentDefaultModel\")?.saveSelection(selection); }\n\t\t\t\t\t\tcatch (error) { ctx.logger?.warn(`acp: default model was not persisted: ${String(error)}`); }\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t\treturn { configOptions };\n\t\t\t} catch (error) {\n\t\t\t\tif (error instanceof AcpModelConfigError) throw invalidParams(error.message);\n\t\t\t\tthrow error;\n\t\t\t}\n\t\t},"
  },
  {
    "find": "function apply(ctx, config) {\n\tconst persistence = ctx.sessionPersistence;\n\tconst logger = ctx.logger;",
    "replace": "function apply(ctx, config) {\n\tconst persistence = (ctx.get === void 0 ? void 0 : ctx.get(\"sessionPersistence\")) ?? ctx.sessionPersistence;\n\tconst logger = ctx.logger;"
  },
  {
    "find": "import { createUserMessage, errorChain } from \"@deepseek-ai/dsh-llm\";",
    "replace": "import { createUserMessage, errorChain, freezeMessage } from \"@deepseek-ai/dsh-llm\";"
  },
  {
    "find": "\t\t\t} finally {\n\t\t\t\tawait handle.close();\n\t\t\t}\n\t\t}\n\t};",
    "replace": "\t\t\t} finally {\n\t\t\t\tawait handle.close();\n\t\t\t}\n\t\t},\n\t\tasync sessionRename(params) {\n\t\t\tassertOpen();\n\t\t\tif (config.webCompatibility !== true) throw invalidParams(\"Web compatibility extensions are not enabled\");\n\t\t\tif (!params || typeof params.sessionId !== \"string\" || params.sessionId.length === 0 || typeof params.title !== \"string\") throw invalidParams(\"sessionId and title are required\");\n\t\t\tconst record = requireSession(brandString(params.sessionId));\n\t\t\tif (record.closing !== void 0) return { ok: false, error: { code: \"session/not-found\", message: \"session is closing\", data: { sessionId: params.sessionId } } };\n\t\t\tconst titles = ctx.get(\"sessionTitle\");\n\t\t\tif (titles === void 0) return { ok: false, error: { code: \"gateway/internal\", message: \"renaming is unavailable: this deployment mounts no session-title service\", data: {} } };\n\t\t\ttry {\n\t\t\t\tconst accepted = titles.rename(record.agent.session, params.title);\n\t\t\t\treturn { ok: true, title: accepted.title, seq: accepted.eventSeq };\n\t\t\t} catch (error) {\n\t\t\t\tif (error instanceof Error && error.name === \"SessionTitleInvalidError\") return { ok: false, error: { code: \"session/title-invalid\", message: error.message, data: { sessionId: params.sessionId } } };\n\t\t\t\treturn { ok: false, error: { code: \"gateway/internal\", message: error instanceof Error ? error.message : String(error), data: {} } };\n\t\t\t}\n\t\t},\n\t\tasync queueAdd(params, signal) {\n\t\t\tassertOpen();\n\t\t\tif (config.webCompatibility !== true) throw invalidParams(\"Web compatibility extensions are not enabled\");\n\t\t\tif (signal?.aborted) throw invalidParams(\"Request cancelled\");\n\t\t\tif (!params || typeof params.sessionId !== \"string\" || params.sessionId.length === 0 || typeof params.requestId !== \"string\" || params.requestId.length === 0 || typeof params.text !== \"string\" || !params.text.trim()) throw invalidParams(\"Invalid queued prompt\");\n\t\t\tif (params.mode !== void 0 && params.mode !== \"queue\" && params.mode !== \"steer\") throw invalidParams(\"Unsupported prompt mode\");\n\t\t\tconst record = requireSession(brandString(params.sessionId));\n\t\t\tif (record.closing !== void 0) return { accepted: false, error: { code: \"session/not-found\", message: \"session is closing\", data: { sessionId: params.sessionId } } };\n\t\t\tconst webPrompt = params.webPrompt !== null && typeof params.webPrompt === \"object\" && !Array.isArray(params.webPrompt) ? params.webPrompt : {};\n\t\t\tconst source = {\n\t\t\t\tkind: \"user\",\n\t\t\t\trpcId: brandString(params.requestId),\n\t\t\t\t...typeof webPrompt.clientTimeZone === \"string\" ? { clientTimeZone: webPrompt.clientTimeZone } : {},\n\t\t\t\t...webPrompt.principal !== null && typeof webPrompt.principal === \"object\" && !Array.isArray(webPrompt.principal) ? { principal: webPrompt.principal } : {}\n\t\t\t};\n\t\t\ttry {\n\t\t\t\tconst message = createUserMessage({ content: [{ type: \"text\", text: params.text }], source });\n\t\t\t\tif (params.mode === \"steer\") record.agent.steer(message);\n\t\t\t\telse record.agent.followup(message);\n\t\t\t\treturn { accepted: true, itemId: message.id };\n\t\t\t} catch (error) {\n\t\t\t\treturn { accepted: false, error: { code: \"session/agent-busy\", message: error instanceof Error ? error.message : String(error), data: { reason: \"QUEUE_ADD_FAILED\" } } };\n\t\t\t}\n\t\t},\n\t\tasync queueUpdate(params) {\n\t\t\tassertOpen();\n\t\t\tif (config.webCompatibility !== true) throw invalidParams(\"Web compatibility extensions are not enabled\");\n\t\t\tif (!params || typeof params.sessionId !== \"string\" || typeof params.itemId !== \"string\" || !params.itemId || !params.action || typeof params.action !== \"object\") throw invalidParams(\"Invalid queue update request\");\n\t\t\tconst record = requireSession(brandString(params.sessionId));\n\t\t\tif (record.closing !== void 0) return { ok: false, error: { code: \"session/queue-item-not-found\", message: \"queued item is no longer pending\", data: { itemId: params.itemId } } };\n\t\t\tconst action = params.action;\n\t\t\tif (action.kind === \"edit\") {\n\t\t\t\tif (!Array.isArray(action.content)) return { ok: false, error: { code: \"gateway/bad-request\", message: \"queue edit content must be an array\", data: {} } };\n\t\t\t\tif (action.content.some(block => !block || block.type !== \"text\" || typeof block.text !== \"string\")) return { ok: false, error: { code: \"session/attachment-invalid\", message: \"queue edits accept text content only\", data: { reason: \"QUEUE_EDIT_NON_TEXT\" } } };\n\t\t\t\tif (!action.content.some(block => block.text.trim().length > 0)) return { ok: false, error: { code: \"gateway/bad-request\", message: \"queue edit content must include non-whitespace text\", data: {} } };\n\t\t\t}\n\t\t\tconst agent = record.agent;\n\t\t\tconst nextTurn = agent.inbox.nextTurn.find(message => message.id === params.itemId);\n\t\t\tconst nextStep = agent.inbox.nextStep.find(message => message.id === params.itemId);\n\t\t\tconst located = nextTurn === void 0 ? nextStep === void 0 ? void 0 : { target: \"next-step\", message: nextStep } : { target: \"next-turn\", message: nextTurn };\n\t\t\tif (located === void 0) return { ok: false, error: { code: \"session/queue-item-not-found\", message: \"queued item is no longer pending\", data: { itemId: params.itemId } } };\n\t\t\tif (action.kind === \"steer\" && (located.target !== \"next-turn\" || agent.status !== \"running\")) return { ok: false, error: { code: \"session/steer-unavailable\", message: \"current turn no longer accepts steering\", data: { itemId: params.itemId } } };\n\t\t\ttry {\n\t\t\t\tif (action.kind === \"edit\") {\n\t\t\t\t\tagent.inbox.replace(params.itemId, freezeMessage({ ...located.message, content: [...action.content] }));\n\t\t\t\t} else if (action.kind === \"remove\") {\n\t\t\t\t\tagent.inbox.remove(params.itemId);\n\t\t\t\t\tconst source = located.message.source;\n\t\t\t\t\tif (source.kind === \"user\" && \"rpcId\" in source) ctx.get(\"fileUploads\")?.retirePrompt?.(agent, source.rpcId);\n\t\t\t\t} else if (action.kind === \"steer\") {\n\t\t\t\t\tagent.inbox.remove(params.itemId);\n\t\t\t\t\tagent.steer(located.message);\n\t\t\t\t} else {\n\t\t\t\t\treturn { ok: false, error: { code: \"gateway/bad-request\", message: \"Unsupported queue action\", data: {} } };\n\t\t\t\t}\n\t\t\t\treturn { ok: true, accepted: true };\n\t\t\t} catch (error) {\n\t\t\t\treturn { ok: false, error: { code: \"gateway/internal\", message: error instanceof Error ? error.message : String(error), data: {} } };\n\t\t\t}\n\t\t},\n\t\tasync queueResume(params) {\n\t\t\tassertOpen();\n\t\t\tif (config.webCompatibility !== true) throw invalidParams(\"Web compatibility extensions are not enabled\");\n\t\t\tif (!params || typeof params.sessionId !== \"string\" || params.sessionId.length === 0) throw invalidParams(\"sessionId is required\");\n\t\t\tconst record = requireSession(brandString(params.sessionId));\n\t\t\tif (record.closing !== void 0) return { ok: false, error: { code: \"session/not-found\", message: \"session is closing\", data: { sessionId: params.sessionId } } };\n\t\t\ttry {\n\t\t\t\trecord.agent.wake();\n\t\t\t\treturn { ok: true, accepted: true };\n\t\t\t} catch (error) {\n\t\t\t\treturn { ok: false, error: { code: \"gateway/internal\", message: error instanceof Error ? error.message : String(error), data: {} } };\n\t\t\t}\n\t\t}\n\t};"
  },
  {
    "find": "\t}).connect(stream);",
    "replace": "\t}).onRequest(\"delta/session/rename\", (params) => params, ({ params }) => implementation.sessionRename(params)).onRequest(\"delta/session/queue/add\", (params) => params, ({ params, signal }) => implementation.queueAdd(params, signal)).onRequest(\"delta/session/queue/update\", (params) => params, ({ params }) => implementation.queueUpdate(params)).onRequest(\"delta/session/queue/resume\", (params) => params, ({ params }) => implementation.queueResume(params)).connect(stream);"
  },
  {
    "find": "\t\tif (inflight === void 0) this.agent.cancel({ kind: \"user\" });\n\t}",
    "replace": "\t\tif (inflight === void 0) this.agent.cancel({ kind: \"user\" }, { keepInbox: this.webCompatibility === true });\n\t}"
  },
  {
    "find": "\t\tthis.agent.cancel({ kind: \"user\" });\n\t\tif (firstCancellation) {",
    "replace": "\t\tthis.agent.cancel({ kind: \"user\" }, { keepInbox: this.webCompatibility === true });\n\t\tif (firstCancellation) {"
  },
  {
    "find": "import { isImageAdmissionError } from \"@deepseek-ai/dsh-attachment\";",
    "replace": "import { isAttachmentError, isImageAdmissionError } from \"@deepseek-ai/dsh-attachment\";"
  },
  {
    "find": "\t\t\ttry {\n\t\t\t\trecord.agent.wake();\n\t\t\t\treturn { ok: true, accepted: true };\n\t\t\t} catch (error) {\n\t\t\t\treturn { ok: false, error: { code: \"gateway/internal\", message: error instanceof Error ? error.message : String(error), data: {} } };\n\t\t\t}\n\t\t}\n\t};",
    "replace": "\t\t\ttry {\n\t\t\t\trecord.agent.wake();\n\t\t\t\treturn { ok: true, accepted: true };\n\t\t\t} catch (error) {\n\t\t\t\treturn { ok: false, error: { code: \"gateway/internal\", message: error instanceof Error ? error.message : String(error), data: {} } };\n\t\t\t}\n\t\t},\n\t\tasync sessionAttachment(params, signal) {\n\t\t\tassertOpen();\n\t\t\tif (config.webCompatibility !== true) throw invalidParams(\"Web compatibility extensions are not enabled\");\n\t\t\tif (!params || !params.attachment || typeof params.attachment !== \"object\") throw invalidParams(\"attachment is required\");\n\t\t\tconst attachments = ctx.get(\"attachments\");\n\t\t\tif (attachments === void 0) return { ok: false, error: { code: \"gateway/internal\", message: \"Unable to read image attachment.\", data: {} } };\n\t\t\ttry {\n\t\t\t\tconst stored = await attachments.readImage(params.attachment);\n\t\t\t\treturn { ok: true, attachment: stored.ref, data: Buffer$1.from(stored.data).toString(\"base64\") };\n\t\t\t} catch (error) {\n\t\t\t\tif (isAttachmentError(error)) return { ok: false, error: { code: \"session/attachment-invalid\", message: error.message, data: { reason: error.code } } };\n\t\t\t\treturn { ok: false, error: { code: \"gateway/internal\", message: \"Unable to read image attachment.\", data: {} } };\n\t\t\t}\n\t\t}\n\t};"
  },
  {
    "find": ".onRequest(\"delta/session/queue/resume\", (params) => params, ({ params }) => implementation.queueResume(params)).connect(stream);",
    "replace": ".onRequest(\"delta/session/queue/resume\", (params) => params, ({ params }) => implementation.queueResume(params)).onRequest(\"delta/session/attachment\", (params) => params, ({ params, signal }) => implementation.sessionAttachment(params, signal)).connect(stream);"
  }
]
const webHistoryEdits = [
  {
    find: `if (!params || typeof params.sessionId !== "string" || params.sessionId.length === 0) throw invalidParams("sessionId is required");
\t\t\tconst sessionId = brandString(params.sessionId);`,
    replace: `if (!params || typeof params.sessionId !== "string" || params.sessionId.length === 0) throw invalidParams("sessionId is required");
\t\t\tif (params.webHistory === true && config.webCompatibility !== true) throw invalidParams("Web history is unavailable outside Web compatibility mode");
\t\t\tconst sessionId = brandString(params.sessionId);`,
  },
  {
    find: '\t\t\t\tconst events = read.events.filter(',
    replace: `\t\t\t\tlet webEvents;
\t\t\t\tlet webCursor;
\t\t\t\tlet webOverflow = false;
\t\t\t\tif (params.webHistory === true) {
\t\t\t\t\twebEvents = [];
\t\t\t\t\tlet webOffset = 0;
\t\t\t\t\tconst projectWebEvent = (event) => ({
\t\t\t\t\t\ttype: event.type,
\t\t\t\t\t\tseq: event.seq,
\t\t\t\t\t\ttime: event.time,
\t\t\t\t\t\tdata: event.data,
\t\t\t\t\t\t...(event.ignorable === true ? { ignorable: true } : {}),
\t\t\t\t\t\t...(event.sourceEventSeqs === void 0 ? {} : { sourceEventSeqs: event.sourceEventSeqs }),
\t\t\t\t\t\t...(event.surfaceOp === void 0 ? {} : { surfaceOp: event.surfaceOp })
\t\t\t\t\t});
\t\t\t\t\tfor (;;) {
\t\t\t\t\t\tconst webLimit = Math.min(1000, 10001 - webEvents.length);
\t\t\t\t\t\tconst webRead = await handle.read(webOffset, webLimit, { signal });
\t\t\t\t\t\tconst remaining = 10000 - webEvents.length;
\t\t\t\t\t\tif (webRead.events.length > remaining) {
\t\t\t\t\t\t\twebEvents.push(...webRead.events.slice(0, remaining).map(projectWebEvent));
\t\t\t\t\t\t\twebOverflow = true;
\t\t\t\t\t\t\tbreak;
\t\t\t\t\t\t}
\t\t\t\t\t\twebEvents.push(...webRead.events.map(projectWebEvent));
\t\t\t\t\t\tif (webRead.events.length < webLimit) break;
\t\t\t\t\t\twebOffset += webRead.events.length;
\t\t\t\t\t}
\t\t\t\t\twebCursor = webEvents.at(-1)?.seq ?? -1;
\t\t\t\t}
\t\t\t\tconst events = read.events.filter(`,
  },
  {
    find: '\t\t\t\t\tevents,\n\t\t\t\t\tnextSeq:',
    replace: '\t\t\t\t\tevents,\n\t\t\t\t\t...(webEvents === void 0 ? {} : { webEvents, webCursor, webOverflow }),\n\t\t\t\t\tnextSeq:',
  },
]
edits.push(...webCreateEdits, ...webHistoryEdits)
let result = original
for (const { find, replace } of edits) {
  if (result.split(find).length !== 2) throw new Error(`Expected one occurrence: ${find.slice(0, 60)}`)
  result = result.replace(find, () => replace)
}
const identity = { order: 6, patch_id: `dsh-acp-${version}-persisted-history-06` }
const encode = data => `${JSON.stringify(data, null, 2)}\n`
const patch = encode({
  schema_version: 1, ...identity, target, version,
  reason: "Expose read-only persisted history and controlled Web compatibility modes on the locked ACP bridge: Web-native history pages, default and explicit agent preset composition, Web prompt source identity, external approvals, default model persistence, session rename, DSH Agent Inbox queue add/update/resume, stored image attachment reads, and blank-session reuse with explicit-id creation.",
  risk: "Web compatibility flags are opt-in for the in-process Web host; standard stdio ACP unchanged. Raw Web history fields, prompt metadata, queue/rename/attachment extensions and session/new preset or blank-session hints are accepted only when webCompatibility is enabled; approvals for ACP-owned sessions use standard session/request_permission with tool title and reason metadata, while externalApprovals remains an opt-out to the host waterfall; Web cancellation preserves the pending inbox.",
  impact: "Enables the in-process Web product kernel to use standard ACP session creation, prompts, cancellation, model configuration, tool permission requests and exact persisted history-page reads while retaining native Web UI approval presentation, presets and blank-session reuse.",
  upstream_status: "not-submitted",
  exit_condition: "Remove when upstream ACP supports persistent history, live text, mid-turn steering, explicit presets and blank-session reuse.",
  tests: ["history.test.mjs","dsh-integration.test.mjs","web-acp-kernel.test.mjs","web-product-kernel.test.mjs","Windows native Web smoke"],
  files: [{ path: 'lib/index.js', baseline_sha256: hash(original), patched_sha256: hash(result), edits }],
})
const entry = { ...identity, file, sha256: hash(patch), target, target_version: version }
if (process.argv.includes('--write')) {
  if (manifest.patches.some(item => item.file !== file && (item.order === identity.order || item.patch_id === identity.patch_id))) throw new Error('Patch order conflict')
  manifest.patches = [...manifest.patches.filter(item => item.file !== file), entry].sort((left, right) => left.order - right.order)
  writeFileSync(join(folder, file), patch)
  writeFileSync(manifestPath, encode(manifest))
} else if (previous?.sha256 !== hash(patch) || read(join(folder, file)) !== patch) {
  throw new Error('ACP history patch is out of date')
}
console.log(`ACP bridge patch: ${edits.length} edits; digest ${entry.sha256}`)
