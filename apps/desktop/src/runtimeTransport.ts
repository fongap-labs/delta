// R6 native bridge: React -> Tauri invoke/listen -> Rust Runtime.
// Commands use `invoke`; runtime events use `listen("delta-runtime-event")`.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { RuntimeEventEnvelopeV1 } from "./runtime-contract";

/** The Tauri event name carrying runtime event frames. */
const RUNTIME_EVENT_CHANNEL = "delta-runtime-event";

export interface DirectRuntimeAcceptance {
  ok: boolean;
  accepted?: boolean;
  runId?: string;
  state?: string;
  error?: string;
}

// -----------------------------------------------------------------------------
// Runtime controls (agent loop verbs)
// -----------------------------------------------------------------------------

export async function directRun(args: {
  sessionId: string;
  modelId: string;
  userInput: string;
  workspace?: string;
  attachments?: unknown[];
  skill?: string;
  mode?: string;
  maxIterations?: number;
  maxRetries?: number;
  source?: unknown;
  onEvent: (event: WsEventEnvelope) => void;
  onError?: (error: unknown) => void;
}): Promise<DirectRuntimeAcceptance> {
  const {
    sessionId, modelId, userInput,
    workspace, attachments, skill, mode, maxIterations, maxRetries, source,
  } = args;
  try {
    const out = await invoke("runtime_run", {
      sessionId, modelId, userInput,
      workspace, attachments, skill, mode, maxIterations, maxRetries, source,
    });
    if (out && (out as any).error) {
      args.onError?.((out as any).error);
      return { ok: false, error: (out as any).error };
    }
    return {
      ok: true,
      accepted: (out as any).accepted === true,
      runId: typeof (out as any).runId === "string" ? (out as any).runId : undefined,
      state: typeof (out as any).state === "string" ? (out as any).state : undefined,
    };
  } catch (e) {
    args.onError?.(e);
    return { ok: false, error: String(e) };
  }
}

export async function directResume(
  sessionId: string,
): Promise<DirectRuntimeAcceptance> {
  try {
    const out = await invoke("runtime_resume", { sessionId });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return {
      ok: true,
      accepted: (out as any).accepted === true,
      runId: typeof (out as any).runId === "string" ? (out as any).runId : undefined,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Whether the runtime has an interrupted run it could resume for this session (read-only). */
export async function directResumable(
  sessionId: string,
): Promise<{ resumable: boolean; runId?: string }> {
  const out = (await invoke("runtime_resumable", { sessionId })) as Record<string, unknown> | null;
  return {
    resumable: out?.resumable === true,
    runId: typeof out?.runId === "string" ? out.runId : undefined,
  };
}

export async function directRetry(
  sessionId: string,
): Promise<DirectRuntimeAcceptance> {
  try {
    const out = await invoke("runtime_retry", { sessionId });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return {
      ok: true,
      accepted: (out as any).accepted === true,
      runId: typeof (out as any).runId === "string" ? (out as any).runId : undefined,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directSteer(
  sessionId: string,
  text: string,
  source?: unknown,
): Promise<DirectRuntimeAcceptance> {
  try {
    const out = await invoke("runtime_steer", { sessionId, text, source });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return {
      ok: true,
      accepted: (out as any).accepted === true,
      runId: typeof (out as any).runId === "string" ? (out as any).runId : undefined,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directFollowUp(
  sessionId: string,
  text: string,
  source?: unknown,
): Promise<DirectRuntimeAcceptance> {
  try {
    const out = await invoke("runtime_follow_up", { sessionId, text, source });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return {
      ok: true,
      accepted: (out as any).accepted === true,
      runId: typeof (out as any).runId === "string" ? (out as any).runId : undefined,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** `cancelled` is false when the runtime had no active run to stop. */
export async function directCancel(
  sessionId: string,
): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  try {
    const out = await invoke("runtime_cancel", { sessionId });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return { ok: true, cancelled: (out as any)?.cancelled !== false };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Lifecycle state of a session's runtime. `active` is true while a turn is running,
 *  waiting on an approval, or cancelling — i.e. the turn is still alive even though
 *  no foreground socket is attached to it (the user switched conversations). */
export async function directRuntimeState(
  sessionId: string,
): Promise<{ ok: boolean; state: string; active: boolean; error?: string }> {
  try {
    const out = (await invoke("runtime_state", { sessionId })) as Record<string, unknown> | null;
    return {
      ok: out?.ok !== false,
      state: typeof out?.state === "string" ? out.state : "idle",
      active: out?.active === true,
      error: typeof out?.error === "string" ? out.error : undefined,
    };
  } catch (e) {
    return { ok: false, state: "idle", active: false, error: String(e) };
  }
}

export async function directMessages(
  sessionId: string,
): Promise<unknown[]> {
  try {
    const out = await invoke("runtime_messages", { sessionId });
    return (out && (out as any).messages) || [];
  } catch {
    return [];
  }
}

export async function directSwitchModel(
  sessionId: string,
  modelId: string,
): Promise<{ ok: boolean; error?: string; notice?: unknown }> {
  try {
    const out = await invoke("runtime_switch_model", { sessionId, modelId });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return { ok: true, notice: (out as any).notice };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directTruncate(
  sessionId: string,
  index: number,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const out = await invoke("runtime_truncate", { sessionId, index });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directHealth(): Promise<unknown> {
  try {
    return await invoke("health");
  } catch (e) {
    return { status: "error", error: String(e) };
  }
}

export async function directApproval(
  sessionId: string,
  decision: string,
  toolCallId?: string,
): Promise<{ ok: boolean; error?: string; toolCallId?: string }> {
  try {
    const out = await invoke("runtime_approval", { sessionId, decision, toolCallId });
    if (out && (out as any).error) return { ok: false, error: (out as any).error };
    return {
      ok: true,
      toolCallId: typeof (out as any).toolCallId === "string" ? (out as any).toolCallId : undefined,
    };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

export const directSetMode = (sessionId: string, mode: string) =>
  invokeAuthority("runtime_set_mode", { sessionId, mode });
export const resolveDirectory = (
  sessionId: string,
  isGranted: boolean,
  path?: string,
  canWrite = false,
) => invokeAuthority("resolve_directory_request", { sessionId, isGranted, path, canWrite });
export const resolvePlan = (
  sessionId: string,
  isApproved: boolean,
  mode?: string,
  feedback?: string,
) => invokeAuthority("resolve_plan_request", { sessionId, isApproved, mode, feedback });
export const resolveQuestion = (sessionId: string, answer: string) =>
  invokeAuthority("resolve_question_request", { sessionId, answer });

async function invokeAuthority(command: string, args: Record<string, unknown> = {}): Promise<any> {
  try {
    return await invoke(command, args);
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

export const directGetSettings = () => invokeAuthority("settings_get");
export const updateModelKey = (apiKey: string) =>
  invokeAuthority("update_model_key", { apiKey });
export const updateModelDefault = (modelId: string) =>
  invokeAuthority("update_model_default", { modelId });
export const directAddModel = (modelId: string) =>
  invokeAuthority("settings_add_model", { modelId });
export const directRemoveModel = (modelId: string) =>
  invokeAuthority("settings_remove_model", { modelId });
export const directSetOnboarded = (isOnboarded: boolean) =>
  invokeAuthority("settings_set_onboarded", { isOnboarded });
export const directSetLanguage = (language: string) =>
  invokeAuthority("settings_set_language", { language });
export const updateContextBar = (isShown: boolean) =>
  invokeAuthority("update_context_bar", { isShown });
export const updateSessionPeek = (count: number) =>
  invokeAuthority("update_session_peek", { count });
export const updateScratchBase = (path: string) =>
  invokeAuthority("update_scratch_base", { path });
export const updatePdfSettings = (patch: Record<string, unknown>) =>
  invokeAuthority("update_pdf_settings", { patch });
export const fetchVisionSettings = () => invokeAuthority("vision_settings");
export const updateVisionSettings = (patch: Record<string, unknown>) =>
  invokeAuthority("update_vision_settings", { patch });
export const updateCompaction = (patch: Record<string, unknown>) =>
  invokeAuthority("update_compaction", { patch });
// Network proxy (which route an outbound request takes). Read comes from the settings
// snapshot, which already reports what `system` mode resolves to.
export const updateProxySettings = (patch: Record<string, unknown>) =>
  invokeAuthority("update_proxy_settings", { patch });
export const directGetProviders = () => invokeAuthority("providers_list");
export const directGetProtocols = () => invokeAuthority("provider_protocols");
export const directSetProvider = (
  name: string,
  fields: Record<string, string>,
  protocol?: string,
) => invokeAuthority("provider_set", { name, fields, protocol });
export const directRemoveProvider = (name: string) =>
  invokeAuthority("provider_remove", { name });
export const fetchProviderModels = (name: string, fields: Record<string, string>) =>
  invokeAuthority("fetch_provider_models", { name, fields });
export const directVerifyProvider = (name: string, fields: Record<string, string>) =>
  invokeAuthority("provider_verify", { name, fields });

// -----------------------------------------------------------------------------
// Runtime event subscription
// -----------------------------------------------------------------------------

/** A raw runtime event envelope as delivered by Tauri events. */
export interface WsEventEnvelope extends RuntimeEventEnvelopeV1<Record<string, unknown>> {}

/**
 * Subscribe to a session's runtime events via Tauri events.
 * Returns an unsubscribe function.
 */
export function directListenSession(
  sessionId: string,
  onEvent: (event: WsEventEnvelope) => void,
): () => void {
  let isDisposed = false;
  let unlisten: (() => void) | undefined;
  listen<WsEventEnvelope>(RUNTIME_EVENT_CHANNEL, (event) => {
    if (isDisposed) return;
    const payload = event.payload as WsEventEnvelope;
    // Filter to this session only.
    if (payload && payload.sessionId === sessionId) {
      onEvent(payload);
    }
  }).then((fn) => {
    if (isDisposed && fn) fn();
    else if (fn) unlisten = fn;
  });
  return () => {
    isDisposed = true;
    unlisten?.();
  };
}

const RUNTIME_SESSION_EVENT_TYPES = new Set<string>([
  "ready",
  "inbound",
  "turn_start",
  "assistant_delta",
  "reasoning_delta",
  "assistant_message",
  "tool_proposed",
  "permission_required",
  "directory_requested",
  "question_requested",
  "plan_proposed",
  "tool_started",
  "tool_finished",
  "artifact_updated",
  "iteration_end",
  "turn_end",
  "error",
  "input_rejected",
  "interrupted",
  "model_changed",
  "memory_saved",
  "compacting",
  "compacted",
  "notice",
  "turn_done",
]);

export { RUNTIME_SESSION_EVENT_TYPES };

// -----------------------------------------------------------------------------
// R6 Application Control Plane — Session/Workspace via direct IPC.
// Mirrors the removed FastAPI /v1/sessions + /v1/workspaces read/write shapes so
// api.ts callers can switch to IPC unchanged.
// -----------------------------------------------------------------------------

export async function directListSessions(workspace?: string): Promise<unknown> {
  try {
    return await invoke("sessions_list", workspace ? { workspace } : {});
  } catch (e) {
    return { sessions: [], error: String(e) };
  }
}

export async function directSessionMessages(sessionId: string): Promise<unknown> {
  try {
    return await invoke("session_messages", { sessionId });
  } catch (e) {
    return { messages: [], error: String(e) };
  }
}

export async function directStatisticsTools(): Promise<unknown> {
  try {
    return await invoke("statistics_tools");
  } catch (e) {
    return { tools: [], error: String(e) };
  }
}

export async function directPackStatus(): Promise<unknown> {
  try {
    return await invoke("runtime_pack_status");
  } catch (e) {
    return { published: false, error: String(e) };
  }
}

export async function directPackInstall(): Promise<unknown> {
  try {
    return await invoke("runtime_pack_install");
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directStatisticsRun(tool: string, args: Record<string, unknown>, workspace: string): Promise<unknown> {
  try {
    return await invoke("statistics_run", { tool, arguments: args, workspace });
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directSearchConversations(workspace: string, query: string): Promise<unknown> {
  try {
    return await invoke("conversations_search", { workspace, query });
  } catch (e) {
    return { ok: false, hits: [], error: String(e) };
  }
}

export async function directSearchLibrary(
  workspace: string,
  query: string,
  limit?: number,
): Promise<unknown> {
  try {
    return await invoke("library_search", { workspace, query, limit });
  } catch (e) {
    return { ok: false, hits: [], error: String(e) };
  }
}

export async function directSessionRename(
  sessionId: string,
  title: string,
): Promise<unknown> {
  try {
    return await invoke("session_rename", { sessionId, title });
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function updateSessionFlags(
  sessionId: string,
  flags: { pinned?: boolean; archived?: boolean },
): Promise<unknown> {
  try {
    return await invoke("update_session_flags", {
      sessionId,
      isPinned: flags.pinned,
      isArchived: flags.archived,
    });
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directSessionDelete(sessionId: string): Promise<unknown> {
  try {
    return await invoke("session_delete", { sessionId });
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function directRecentWorkspaces(): Promise<unknown> {
  try {
    return await invoke("workspaces_recent");
  } catch (e) {
    return { workspaces: [], error: String(e) };
  }
}

export function directListenApp(
  onEvent: (event: WsEventEnvelope) => void,
): () => void {
  let isDisposed = false;
  let unlisten: (() => void) | undefined;
  listen<WsEventEnvelope>(RUNTIME_EVENT_CHANNEL, (event) => {
    if (isDisposed) return;
    const payload = event.payload as WsEventEnvelope;
    if (payload && payload.sessionId === null) onEvent(payload);
  }).then((fn) => {
    if (isDisposed && fn) fn();
    else if (fn) unlisten = fn;
  });
  return () => {
    isDisposed = true;
    unlisten?.();
  };
}

export const directPickFolder = () => invokeAuthority("pick_folder");
export const directOpenWorkspace = (path: string, shouldCreate: boolean) =>
  invokeAuthority("workspace_open", { path, shouldCreate });
export const directTrustedWorkspaces = () => invokeAuthority("workspaces_trusted");
export const updateWorkspaceTrust = (path: string, isTrusted: boolean) =>
  invokeAuthority("update_workspace_trust", { path, isTrusted });
export const directSessionRevert = (sessionId: string, index: number) =>
  invokeAuthority("session_revert", { sessionId, index });
export const directSessionBranch = (sessionId: string, index: number, title?: string) =>
  invokeAuthority("session_branch", { sessionId, index, title });
export const directUndoFiles = (sessionId: string, runId: string) =>
  invokeAuthority("session_undo_files", { sessionId, runId });
export const directRestoreVersion = (sessionId: string, backup: string, target: string) =>
  invokeAuthority("restore_file_version", { sessionId, backup, target });
export const directReadSearch = () => invokeAuthority("read_search_settings", {});
// Egress levels (ADR-0057): where a workspace's content may be sent. Only these settings commands change them.
export const directEgressSettings = () => invokeAuthority("get_egress_settings", {});
// The completion webhook (B5): saved URL, the change, and a test post judged by the egress level.
// The local library (B1): folders in it, indexing one, taking one out.
export const directLibraryRoots = () => invokeAuthority("library_roots", {});
export const directLibraryIndex = (root: string) => invokeAuthority("library_index", { root });
export const directLibraryRemove = (root: string) => invokeAuthority("library_remove", { root });
// What the user has allowed without being asked (A3): session grants and workspace rules.
export const directApprovalRules = (sessionId: string, workspace: string) =>
  invokeAuthority("approval_rules", { sessionId, workspace });
export const directRevokeRule = (
  scope: string,
  sessionId: string,
  workspace: string,
  tool: string,
  command: string | null,
) => invokeAuthority("revoke_approval_rule", { scope, sessionId, workspace, tool, command });
export const directWebhookSettings = () => invokeAuthority("get_webhook_settings", {});
export const updateWebhookSettings = (url: string | null, isEnabled: boolean, isDetailed: boolean) =>
  invokeAuthority("set_webhook_settings", { url, isEnabled, isDetailed });
export const directTestWebhook = (workspace: string) => invokeAuthority("test_webhook", { workspace });
export const updateEgressDefault = (level: string, isConfirmed: boolean) =>
  invokeAuthority("set_egress_default", { level, isConfirmed });
export const updateWorkspaceEgress = (workspace: string, level: string | null, isConfirmed: boolean) =>
  invokeAuthority("set_workspace_egress", { workspace, level, isConfirmed });
export const updateEndpointMark = (host: string, mark: string | null, isConfirmed: boolean) =>
  invokeAuthority("set_endpoint_mark", { host, mark, isConfirmed });
export const updateLocalOnly = (server: string, isLocalOnly: boolean, isConfirmed: boolean) =>
  invokeAuthority("set_local_only", { server, isLocalOnly, isConfirmed });
export const updatePathRule = (
  workspace: string,
  path: string,
  destinationClass: string,
  rule: string | null,
  isConfirmed: boolean,
) => invokeAuthority("set_path_rule", { workspace, path, class: destinationClass, rule, isConfirmed });
export const directWriteSearch = (engines: unknown) =>
  invokeAuthority("write_search_settings", { engines });
export const directProbeEngine = (id: string) => invokeAuthority("probe_search_engine", { id });
export const updateSessionReasoning = (sessionId: string, effort: string) =>
  invokeAuthority("update_session_reasoning", { sessionId, effort });
export const directSessionRoots = (sessionId: string) =>
  invokeAuthority("session_roots", { sessionId });
export const addSessionRoot = (sessionId: string, path: string, canWrite: boolean) =>
  invokeAuthority("add_session_root", { sessionId, path, canWrite });
export const deleteSessionRoot = (sessionId: string, path: string) =>
  invokeAuthority("delete_session_root", { sessionId, path });
export const getSessionUnattended = (sessionId: string) =>
  invokeAuthority("get_session_unattended", { sessionId });
export const updateSessionUnattended = (sessionId: string, isUnattended: boolean) =>
  invokeAuthority("update_session_unattended", { sessionId, isUnattended });
export const directListInbox = (sessionId?: string, itemState?: string) =>
  invokeAuthority("inbox_list", { sessionId, itemState });
export const directResolveInbox = (id: string, resolution: string) =>
  invokeAuthority("inbox_resolve", { id, resolution });
export const directListArtifacts = (sessionId: string) =>
  invokeAuthority("artifacts_list", { sessionId });
export const directReadArtifact = (sessionId: string, path: string) =>
  invokeAuthority("artifact_read", { sessionId, path });
export const directVerifyArtifact = (sessionId: string, path: string) =>
  invokeAuthority("artifact_verify", { sessionId, path });
export const openArtifact = (sessionId: string, path: string, mode: "reveal" | "open") =>
  invokeAuthority("artifact_open", { sessionId, path, mode });
export const directListMemory = () => invokeAuthority("memory_list");
export const directUpdateMemory = (id: number, content: string) =>
  invokeAuthority("memory_update", { id, content });
export const directDeleteMemory = (id: number) =>
  invokeAuthority("memory_delete", { id });
export const directListSuggestions = () => invokeAuthority("memory_candidates");
export const directAcceptSuggestion = (id: number, content?: string) =>
  invokeAuthority("memory_candidate_accept", { id, content: content ?? null });
export const directRejectSuggestion = (id: number) =>
  invokeAuthority("memory_candidate_reject", { id });
export const directExportMemory = () => invokeAuthority("memory_export");
export const directImportMemory = (document: unknown) =>
  invokeAuthority("memory_import", { document });
export const clearMemory = () => invokeAuthority("clear_memory");
export const fetchMemorySettings = () => invokeAuthority("memory_settings");
export const updateMemorySettings = (patch: Record<string, unknown>) =>
  invokeAuthority("update_memory_settings", { patch });

// Project grouping (sidebar organisation), owned by the Rust authority.
export const directGetProjects = () => invokeAuthority("projects_get");
export const directCreateProject = (name: string) =>
  invokeAuthority("projects_create", { name });
export const directRenameProject = (id: string, name: string) =>
  invokeAuthority("projects_rename", { id, name });
export const directRemoveProject = (id: string) =>
  invokeAuthority("projects_remove", { id });
export const directToggleProject = (id: string) =>
  invokeAuthority("projects_toggle", { id });
export const directAssignProject = (sessionId: string, projectId: string | null) =>
  invokeAuthority("projects_assign", { sessionId, projectId });
export const directSetProjectInstructions = (id: string, instructions: string) =>
  invokeAuthority("projects_set_instructions", { id, instructions });
export const directAddProjectFile = (id: string, path: string) =>
  invokeAuthority("projects_add_file", { id, path });
export const directRemoveProjectFile = (id: string, path: string) =>
  invokeAuthority("projects_remove_file", { id, path });
export const directListA2aAgents = () => invokeAuthority("a2a_agents_list");
export const directRegisterA2aAgent = (id: string, title: string, url: string, token: string) =>
  invokeAuthority("a2a_agent_register", { id, title, url, token });
export const directRemoveA2aAgent = (id: string) => invokeAuthority("a2a_agent_remove", { id });
export const directSetA2aAgentEnabled = (id: string, enabled: boolean) =>
  invokeAuthority("a2a_agent_set_enabled", { id, enabled });
export const directListAutomations = () => invokeAuthority("automations_list");
export const fetchDenialThreshold = () => invokeAuthority("automation_denial_threshold");
export const updateDenialThreshold = (threshold: number) =>
  invokeAuthority("set_denial_threshold", { threshold });
export const directCreateAutomation = (payload: Record<string, unknown>) =>
  invokeAuthority("automation_create", { payload });
export const directGetAutomation = (id: string) =>
  invokeAuthority("automation_get", { id });
export const directUpdateAutomation = (id: string, changes: Record<string, unknown>) =>
  invokeAuthority("automation_update", { id, changes });
export const directDeleteAutomation = (id: string) =>
  invokeAuthority("automation_delete", { id });
export const describeAutomationCron = (cron: string) =>
  invokeAuthority("automation_describe_cron", { cron });
export const buildAutomationCron = (time: string, frequency: string) =>
  invokeAuthority("automation_build_cron", { time, frequency });
export const updateAutomationSeen = (id: string) =>
  invokeAuthority("update_automation_seen", { id });
export const prepareAutomationRun = (id: string) =>
  invokeAuthority("prepare_automation_run", { id });
export const finalizeAutomationRun = (id: string, runId: string) =>
  invokeAuthority("finalize_automation_run", { id, runId });
export const directListMcp = () => invokeAuthority("mcp_list");
export const directPutMcp = (name: string, config: Record<string, unknown>) =>
  invokeAuthority("mcp_put", { name, config });
export const directPatchMcp = (name: string, changes: Record<string, unknown>) =>
  invokeAuthority("mcp_patch", { name, changes });
export const directDeleteMcp = (name: string) => invokeAuthority("mcp_delete", { name });
export const directMcpTools = (name: string) => invokeAuthority("mcp_tools", { name });
export const directReloadMcp = () => invokeAuthority("mcp_reload");
export const directConnectMcp = (name: string) => invokeAuthority("mcp_connect", { name });
export const directSignoutMcp = (name: string) => invokeAuthority("mcp_signout", { name });
export const directListAudit = (params: Record<string, unknown>) =>
  invokeAuthority("audit_list", params);
export const directListSources = (runId: string) =>
  invokeAuthority("run_sources_list", { runId });
export const directListSkills = (workspace?: string) =>
  invokeAuthority("skills_list", { workspace });
export const directCreateSkill = (body: Record<string, unknown>) =>
  invokeAuthority("skill_create", { body });
export const directUpdateSkill = (name: string, patch: Record<string, unknown>) =>
  invokeAuthority("skill_update", { name, patch });
export const directDeleteSkill = (name: string, workspace?: string) =>
  invokeAuthority("skill_delete", { name, workspace });
export const directMoveSkill = (name: string, scope: string, workspace?: string) =>
  invokeAuthority("skill_move", { name, scope, workspace });
export const resolveSkillFolder = (name: string, workspace?: string) =>
  invokeAuthority("resolve_skill_folder", { name, workspace });
export const stageSkillUpload = (dataB64: string, filename: string) =>
  invokeAuthority("stage_skill_upload", { dataB64, filename });
export const confirmSkillUpload = (token: string, scope: string, workspace?: string) =>
  invokeAuthority("confirm_skill_upload", { token, scope, workspace });
export const directSessionSkills = (sessionId: string, workspace?: string) =>
  invokeAuthority("session_skills", { sessionId, workspace });
export const updateSessionSkill = (
  sessionId: string,
  skill: string,
  isEnabled: boolean,
  shouldClear: boolean,
  workspace?: string,
) => invokeAuthority("update_session_skill", { sessionId, skill, isEnabled, shouldClear, workspace });
export const directListConnectors = () => invokeAuthority("connectors_list");
export const directConnectConnector = (name: string, fields: Record<string, string>) =>
  invokeAuthority("connector_connect", { name, fields });
export const directDisconnectConnector = (name: string) =>
  invokeAuthority("connector_disconnect", { name });
export const applyConnectorTools = (name: string, toolStates: Record<string, boolean>) =>
  invokeAuthority("update_connector_tools", { name, toolStates });
export const directConnectorAction = (name: string, action: string, payload: unknown = {}) =>
  invokeAuthority("connector_action", { name, action, payload });
export const directSessionConnections = (sessionId: string) =>
  invokeAuthority("session_connections", { sessionId });
export const updateSessionConnection = (
  sessionId: string,
  connector: string,
  isEnabled: boolean,
  shouldClear: boolean,
) => invokeAuthority("update_session_connection", { sessionId, connector, isEnabled, shouldClear });
export const directListSubscriptions = () => invokeAuthority("subscriptions_list");
export const directAddSubscription = (sessionId: string, channel: string) =>
  invokeAuthority("subscription_add", { sessionId, channel });
export const directRemoveSubscription = (sessionId: string, channel: string) =>
  invokeAuthority("subscription_remove", { sessionId, channel });
export const listInboxRoutes = () => invokeAuthority("list_inbox_routes");
export const updateInboxRoutes = (name: string, channel: string | null, target: string) =>
  invokeAuthority("update_inbox_routes", { name, channel, target });
export const directListUnrouted = () => invokeAuthority("unrouted_list");
export const directRecentChannels = () => invokeAuthority("recent_channels");
export const getDmRoute = () => invokeAuthority("get_dm_route");
export const updateDmRoute = (sessionId: string) =>
  invokeAuthority("update_dm_route", { sessionId });
export const directBrowserState = () => invokeAuthority("browser_state");
export const directBrowserScreenshot = () => invokeAuthority("browser_screenshot");
export const directBrowserClose = () => invokeAuthority("browser_close");

// -----------------------------------------------------------------------------
// Native extension lifecycle
// -----------------------------------------------------------------------------

export const directListExtensions = () => invokeAuthority("extensions_list");
export const directToggleExtension = (source: string, isEnabled: boolean) =>
  invokeAuthority("extensions_set_enabled", { source, isEnabled });
export const directUninstallExtension = (source: string) =>
  invokeAuthority("extensions_uninstall", { source });
export const directRollbackExtension = (source: string) =>
  invokeAuthority("extensions_rollback", { source });
export const directInstallExtension = (source: string, payload: string) =>
  invokeAuthority("extensions_install", { source, payload });
export const directUpdateExtension = (source: string, payload: string) =>
  invokeAuthority("extensions_update", { source, payload });
export const directConfigureExtension = (source: string, config: unknown) =>
  invokeAuthority("extensions_configure", { source, config });

// -----------------------------------------------------------------------------
// External agent configuration
// -----------------------------------------------------------------------------

export interface AgentConfigRow {
  id: string;
  descriptor: {
    id: string;
    title: string;
    version: string;
    protocols: string[];
    capabilities: Record<string, boolean>;
  };
  command: { program: string; args: string[]; env_keys: string[]; event_stream: string };
  state: string;
  generation?: number;
  has_backup?: boolean;
  updated_at?: number;
}

export const directListAgents = () => invokeAuthority("agents_list");
export const directRegisterAgent = (input: {
  id: string;
  title: string;
  program: string;
  args: string[];
  env: Record<string, string>;
  capabilities: Record<string, boolean>;
  eventStream?: string;
}) =>
  invokeAuthority("agents_register", {
    id: input.id,
    title: input.title,
    program: input.program,
    args: input.args,
    env: input.env,
    capabilities: input.capabilities,
    eventStream: input.eventStream,
  });
export const directToggleAgent = (id: string, isEnabled: boolean) =>
  invokeAuthority("agents_set_enabled", { id, isEnabled });
export const directRollbackAgent = (id: string) =>
  invokeAuthority("agents_rollback", { id });

// Experience promotion lifecycle
// -----------------------------------------------------------------------------

export interface PromotionRow {
  id: string;
  kind: string;
  title: string;
  content: string;
  source_runs: string[];
  requested_permissions: string[];
  state: string;
  version: number;
  evaluation?: { eligible: boolean; score: number; reasons: string[] } | null;
  history?: unknown[];
}

export const directListPromotions = () => invokeAuthority("promotion_list");
export const directProposePromotion = (input: {
  kind: string;
  title: string;
  content: string;
  sourceRuns: string[];
  successfulRuns: number;
  failedRuns: number;
  validatedArtifacts: number;
}) =>
  invokeAuthority("promotion_propose", {
    kind: input.kind,
    title: input.title,
    content: input.content,
    sourceRuns: input.sourceRuns,
    successfulRuns: input.successfulRuns,
    failedRuns: input.failedRuns,
    validatedArtifacts: input.validatedArtifacts,
  });
export const directEvaluatePromotion = (id: string) =>
  invokeAuthority("promotion_evaluate", { id });
export const directPromotePromotion = (id: string) =>
  invokeAuthority("promotion_promote", { id });
export const directRejectPromotion = (id: string) =>
  invokeAuthority("promotion_reject", { id });
export const directRollbackPromotion = (id: string) =>
  invokeAuthority("promotion_rollback", { id });
