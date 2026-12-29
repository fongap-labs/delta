// Web compatibility additions for session/new on the already-patched dsh-acp bridge:
// explicit agent preset selection, blank-session reuse and restored-session adoption support.
// Keep inserted patch code free of template literals so these edits stay readable.

const helper = `\tconst isBlankSession = (agent) => {
\t\tconst boundary = ctx.agents.turnBoundaryOf(agent.session);
\t\treturn boundary.openTurnStartSeq === null && boundary.lastTurn === 0;
\t};
\tconst inspectStoredSession = async (sessionId, signal, headerPreset) => {
\t\tlet handle;
\t\tlet blank = true;
\t\tlet recordedPreset = typeof headerPreset === "string" ? headerPreset : void 0;
\t\ttry {
\t\t\thandle = await persistence.open(sessionId, "read", { signal });
\t\t\tlet offset = 0;
\t\t\tfor (;;) {
\t\t\t\tconst read = await handle.read(offset, 200, { signal });
\t\t\t\tfor (const event of read.events) {
\t\t\t\t\tif (event.type === "turn/start"
\t\t\t\t\t\t|| event.type === "user/message" && event.data?.source?.kind === "user"
\t\t\t\t\t\t|| event.type === "agent/inbox/spliced" && Array.isArray(event.data?.inserted) && event.data.inserted.length > 0) {
\t\t\t\t\t\tblank = false;
\t\t\t\t\t\tbreak;
\t\t\t\t\t}
\t\t\t\t\tif (event.type === "agent-preset/selected" && typeof event.data?.agentPreset === "string") recordedPreset = event.data.agentPreset;
\t\t\t\t}
\t\t\t\tif (!blank || read.events.length < 200) break;
\t\t\t\toffset += read.events.length;
\t\t\t\tif (offset > 10000) { blank = false; break; }
\t\t\t}
\t\t} catch {
\t\t\tblank = false;
\t\t} finally {
\t\t\tif (handle !== void 0) {
\t\t\t\ttry { await handle.close(); } catch { blank = false; }
\t\t\t}
\t\t}
\t\treturn { blank, recordedPreset };
\t};
\tconst reuseBlankSession = async (params, blankId, reusable, agentPreset, signal, reserved) => {
\t\tconst presets = ctx.get("agentPresets");
\t\tconst liveRecord = sessions.get(blankId);
\t\tif (liveRecord !== void 0) {
\t\t\tconst canReuseLive = () => reserved
\t\t\t\t&& liveRecord.closing === void 0 && liveRecord.inflight === void 0
\t\t\t\t&& liveRecord.agent.status !== "running"
\t\t\t\t&& liveRecord.agent.session.header.origin !== "subagent"
\t\t\t\t&& (liveRecord.agent.inbox?.nextTurn?.length ?? 0) === 0
\t\t\t\t&& (liveRecord.agent.inbox?.nextStep?.length ?? 0) === 0
\t\t\t\t&& isBlankSession(liveRecord.agent);
\t\t\tif (!reusable || !canReuseLive()) return;
\t\t\tlet directoryMatches;
\t\t\ttry { directoryMatches = await sameDirectory(liveRecord.agent.session.header.cwd, params.cwd); } catch { return; }
\t\t\tif (!directoryMatches) return;
\t\t\tconst inspected = await inspectStoredSession(blankId, signal, presets?.presetForSession?.(liveRecord.agent.session));
\t\t\tif (!inspected.blank || agentPreset !== void 0 && inspected.recordedPreset !== void 0 && inspected.recordedPreset !== agentPreset) return;
\t\t\tif (!canReuseLive()) return;
\t\t\treturn { sessionId: blankId, record: liveRecord, reusedLive: true };
\t\t}
\t\tif (!reserved || ctx.agents.get(blankId) !== void 0 || ctx.sessions.get(blankId) !== void 0) return;
\t\tlet snapshot;
\t\ttry { snapshot = await persistence.stat(blankId, { signal }); } catch { return; }
\t\tif (snapshot === void 0) return { sessionId: blankId };
\t\tif (!reusable || snapshot.header.origin === "subagent") return;
\t\tlet directoryMatches;
\t\ttry { directoryMatches = await sameDirectory(snapshot.header.cwd, params.cwd); } catch { return; }
\t\tif (!directoryMatches) return;
\t\tconst inspected = await inspectStoredSession(blankId, signal, snapshot.header.agentPreset);
\t\tif (!inspected.blank || agentPreset !== void 0 && inspected.recordedPreset !== void 0 && inspected.recordedPreset !== agentPreset) return;
\t\tif (ctx.agents.get(blankId) !== void 0 || ctx.sessions.get(blankId) !== void 0) return;
\t\tlet resumed;
\t\ttry {
\t\t\tresumed = await AcpSession.resume(ctx, {
\t\t\t\tsessionId: blankId,
\t\t\t\tcwd: params.cwd,
\t\t\t\tmcpServers: params.mcpServers,
\t\t\t\tagentOptions: agentOptions(config),
\t\t\t\tsignal,
\t\t\t\tnotify,
\t\t\t\tagentPreset,
\t\t\t\twebCompatibility: config.webCompatibility === true
\t\t\t});
\t\t} catch (error) {
\t\t\tif (error instanceof AcpMcpConfigError) throw invalidParams(error.message);
\t\t\treturn;
\t\t}
\t\ttry {
\t\t\tconst afterResume = await inspectStoredSession(blankId, signal, snapshot.header.agentPreset);
\t\t\tif (resumed.agent.session.header.origin === "subagent" || resumed.agent.status === "running"
\t\t\t\t|| (resumed.agent.inbox?.nextTurn?.length ?? 0) > 0 || (resumed.agent.inbox?.nextStep?.length ?? 0) > 0
\t\t\t\t|| !isBlankSession(resumed.agent) || !afterResume.blank
\t\t\t\t|| agentPreset !== void 0 && afterResume.recordedPreset !== void 0 && afterResume.recordedPreset !== agentPreset) {
\t\t\t\tawait resumed.close("session is not blank after resume");
\t\t\t\treturn;
\t\t\t}
\t\t\tif (agentPreset !== void 0 && presets !== void 0 && presets.presetForSession(resumed.agent.session) !== agentPreset) {
\t\t\t\tresumed.agent.session.append("agent-preset/selected", { agentPreset });
\t\t\t}
\t\t\treturn { sessionId: blankId, record: resumed };
\t\t} catch (error) {
\t\t\ttry { await resumed.close("blank session reuse validation failed"); } catch {}
\t\t\tthrow error;
\t\t}
\t};`;

const newSessionPresetAndReuse = `\t\t\tlet reservedBlank;
\t\t\tif (config.webCompatibility === true && typeof params._meta?.["delta/blankSessionId"] === "string" && params._meta["delta/blankSessionId"].length > 0) {
\t\t\t\tconst requestedBlank = brandString(params._meta["delta/blankSessionId"]);
\t\t\t\tif (!activating.has(requestedBlank)) {
\t\t\t\t\tactivating.add(requestedBlank);
\t\t\t\t\treservedBlank = requestedBlank;
\t\t\t\t}
\t\t\t}
\t\t\ttry {
\t\t\t\tlet sessionId = brandString(randomUUID());
\t\t\t\tlet agentPreset;
\t\t\t\tif (config.webCompatibility === true) {
\t\t\t\t\tconst requestedPreset = typeof params._meta?.["delta/agentPreset"] === "string" && params._meta["delta/agentPreset"].length > 0 ? params._meta["delta/agentPreset"] : void 0;
\t\t\t\t\tconst presets = ctx.get("agentPresets");
\t\t\t\t\tif (presets !== void 0) {
\t\t\t\t\t\ttry { agentPreset = (await presets.resolve(requestedPreset)).id; }
\t\t\t\t\t\tcatch (error) { throw invalidParams(error instanceof Error ? error.message : requestedPreset === void 0 ? "No default agent preset is configured" : "Unknown agent preset: " + requestedPreset); }
\t\t\t\t\t}
\t\t\t\t}
\t\t\t\tlet record;
\t\t\t\tlet reusedLive = false;
\t\t\t\tif (reservedBlank !== void 0) {
\t\t\t\t\tconst reuse = await reuseBlankSession(params, reservedBlank, params._meta?.["delta/blankReusable"] === true, agentPreset, signal, true);
\t\t\t\t\tif (reuse !== void 0) {
\t\t\t\t\t\tsessionId = reuse.sessionId;
\t\t\t\t\t\trecord = reuse.record;
\t\t\t\t\t\treusedLive = reuse.reusedLive === true;
\t\t\t\t\t}
\t\t\t\t}
\t\t\t\tif (record === void 0) {
\t\t\t\t\tconst createRecord = (candidate) => AcpSession.create(ctx, {
\t\t\t\t\t\tsessionId: candidate,
\t\t\t\t\t\tcwd: params.cwd,
\t\t\t\t\t\tmcpServers: params.mcpServers,
\t\t\t\t\t\tagentOptions: agentOptions(config),
\t\t\t\t\t\tsignal,
\t\t\t\t\t\tnotify,
\t\t\t\t\t\tagentPreset,
\t\t\t\t\t\twebCompatibility: config.webCompatibility === true
\t\t\t\t\t});
\t\t\t\t\ttry {
\t\t\t\t\t\trecord = await createRecord(sessionId);
\t\t\t\t\t} catch (error) {
\t\t\t\t\t\tif (error instanceof AcpMcpConfigError) throw invalidParams(error.message);
\t\t\t\t\t\tif (reservedBlank !== void 0 && sessionId === reservedBlank && error instanceof Error && (error.name === "SessionAlreadyExistsError" || error.name === "SessionAlreadyOwnedError")) {
\t\t\t\t\t\t\tsessionId = brandString(randomUUID());
\t\t\t\t\t\t\ttry {
\t\t\t\t\t\t\t\trecord = await createRecord(sessionId);
\t\t\t\t\t\t\t} catch (retryError) {
\t\t\t\t\t\t\t\tif (retryError instanceof AcpMcpConfigError) throw invalidParams(retryError.message);
\t\t\t\t\t\t\t\tthrow retryError;
\t\t\t\t\t\t\t}
\t\t\t\t\t\t} else {
\t\t\t\t\t\t\tthrow error;
\t\t\t\t\t\t}
\t\t\t\t\t}
\t\t\t\t}
\t\t\t\tsessions.set(sessionId, record);
\t\t\t\ttry {
\t\t\t\t\tconst configOptions = await record.configOptions(signal);
\t\t\t\t\tassertOpen();
\t\t\t\t\tawait ctx.sessions.flush(record.agent.session);
\t\t\t\t\tassertOpen();
\t\t\t\t\treturn {
\t\t\t\t\t\tsessionId,
\t\t\t\t\t\tconfigOptions
\t\t\t\t\t};
\t\t\t\t} catch (error) {
\t\t\t\t\tif (!reusedLive) {
\t\t\t\t\t\tif (sessions.get(sessionId) === record) sessions.delete(sessionId);
\t\t\t\t\t\tawait record.close("session/new activation failed");
\t\t\t\t\t}
\t\t\t\t\tthrow error;
\t\t\t\t}
\t\t\t} finally {
\t\t\t\tif (reservedBlank !== void 0) activating.delete(reservedBlank);
\t\t\t}`;

export const webCreateEdits = [
  {
    find: `\t\t\tconst sessionId = brandString(randomUUID());
\t\t\tlet agentPreset;
\t\t\tif (config.webCompatibility === true) {
\t\t\t\tconst presets = ctx.get("agentPresets");
\t\t\t\tif (presets !== void 0) {
\t\t\t\t\ttry { agentPreset = (await presets.resolve(void 0)).id; }
\t\t\t\t\tcatch (error) { throw invalidParams(error instanceof Error ? error.message : "No default agent preset is configured"); }
\t\t\t\t}
\t\t\t}
\t\t\tlet record;
\t\t\ttry {
\t\t\t\trecord = await AcpSession.create(ctx, {
\t\t\t\t\tsessionId,
\t\t\t\t\tcwd: params.cwd,
\t\t\t\t\tmcpServers: params.mcpServers,
\t\t\t\t\tagentOptions: agentOptions(config),
\t\t\t\t\tsignal,
\t\t\t\t\tnotify,
\t\t\t\t\tagentPreset,
\t\t\t\t\twebCompatibility: config.webCompatibility === true
\t\t\t\t});
\t\t\t} catch (error) {
\t\t\t\tif (error instanceof AcpMcpConfigError) throw invalidParams(error.message);
\t\t\t\tthrow error;
\t\t\t}
\t\t\t/* v8 ignore next 4 -- a real stdio close can race an in-flight create. */
\t\t\tif (closed) {
\t\t\t\tawait record.close("connection closed during session/new");
\t\t\t\tthrow internalError("connection closed during session/new");
\t\t\t}
\t\t\tsessions.set(sessionId, record);
\t\t\ttry {
\t\t\t\tconst configOptions = await record.configOptions(signal);
\t\t\t\tassertOpen();
\t\t\t\tawait ctx.sessions.flush(record.agent.session);
\t\t\t\tassertOpen();
\t\t\t\treturn {
\t\t\t\t\tsessionId,
\t\t\t\t\tconfigOptions
\t\t\t\t};
\t\t\t} catch (error) {
\t\t\t\tsessions.delete(sessionId);
\t\t\t\tawait record.close("session/new activation failed");
\t\t\t\tthrow error;
\t\t\t}`,
    replace: newSessionPresetAndReuse,
  },
  {
    find: `\tconst implementation = {
\t\tasync initialize(_params) {`,
    replace: `${helper}\tconst implementation = {
\t\tasync initialize(_params) {`,
  },
  {
    find: `\t\t\t\ttry {
\t\t\t\t\trecord = await AcpSession.resume(ctx, {
\t\t\t\t\t\tsessionId,
\t\t\t\t\t\tcwd: params.cwd,
\t\t\t\t\t\tmcpServers: params.mcpServers ?? [],
\t\t\t\t\t\tagentOptions: agentOptions(config),
\t\t\t\t\t\tsignal,
\t\t\t\t\t\tnotify
\t\t\t\t\t});
\t\t\t\t} catch (error) {`,
    replace: `\t\t\t\ttry {
\t\t\t\t\trecord = await AcpSession.resume(ctx, {
\t\t\t\t\t\tsessionId,
\t\t\t\t\t\tcwd: params.cwd,
\t\t\t\t\t\tmcpServers: params.mcpServers ?? [],
\t\t\t\t\t\tagentOptions: agentOptions(config),
\t\t\t\t\t\tsignal,
\t\t\t\t\t\tnotify,
\t\t\t\t\t\t...config.webCompatibility === true ? {
\t\t\t\t\t\t\twebCompatibility: true,
\t\t\t\t\t\t\t...typeof persisted.agentPreset === "string" ? { agentPreset: persisted.agentPreset } : {}
\t\t\t\t\t\t} : {}
\t\t\t\t\t});
\t\t\t\t} catch (error) {`,
  },
]
