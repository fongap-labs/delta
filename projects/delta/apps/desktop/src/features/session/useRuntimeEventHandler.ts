import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  announceMemoryChanged,
  getSessionMessages,
  type MessageSource,
  type WorkspaceCommandTrust,
} from "../../api";
import { interruptActiveTools, itemsFromMessages, memorySuggestionFrom, withUserIndexes } from "../../itemsFromMessages";
import { finishToolCall, markToolStart } from "../../toolTiming";
import { addTurnUsage } from "../../usage";
import { normalizeTodos } from "../../todoItems";
import { humanizeTool, resolveHumanLine } from "../../humanize";
import type { TranslationKey } from "@delta/i18n/en";
import type { CompletionFile } from "../../completionNotice";
import type { Item, SessionUsage, TodoItem, WsEvent } from "../../types";

export interface RuntimeEventDeps {
  streamingRef: RefObject<string>;
  reasoningRef: RefObject<string>;
  setStreaming: (value: string | ((current: string) => string)) => void;
  setReasoningStream: (value: string) => void;
  setItems: Dispatch<SetStateAction<Item[]>>;
  foregroundSessionIdRef: RefObject<string>;
  sessionId: string;
  setCompacting: Dispatch<SetStateAction<boolean>>;
  setRetryInfo: Dispatch<SetStateAction<{ attempt: number; max: number } | null>>;
  setStopping: Dispatch<SetStateAction<boolean>>;
  setConnected: Dispatch<SetStateAction<boolean>>;
  setModel: Dispatch<SetStateAction<string>>;
  setMode: Dispatch<SetStateAction<string>>;
  setWorkspaceTrustRequest: Dispatch<SetStateAction<WorkspaceCommandTrust | null>>;
  setWorkspace: Dispatch<SetStateAction<string | null>>;
  setRunning: Dispatch<SetStateAction<boolean>>;
  lastAnswerRef: RefObject<string>;
  turnFilesRef: RefObject<CompletionFile[]>;
  setStepInfo: Dispatch<SetStateAction<{ label: string } | null>>;
  setUsage: Dispatch<SetStateAction<SessionUsage>>;
  setTodo: Dispatch<SetStateAction<TodoItem[]>>;
  unattendedRef: RefObject<boolean>;
  stoppedByUserRef: RefObject<string | null>;
  tr: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  humanT: (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
  refreshSessions: () => void;
  refreshArtifacts: () => void;
  recordArtifactUpdate: (update: Record<string, unknown>) => void;
  drainQueue: () => void;
  notifyTurnDone: () => void;
  newId: () => string;
  FILE_WRITE_TOOLS: Set<string>;
  setComposerNotice: Dispatch<SetStateAction<string | null>>;
  activeRunRef: RefObject<{ taskId: string; runId: string; sessionId: string } | null>;
  finalizeAutomationRun: (taskId: string, runId: string) => Promise<unknown>;
}

/// The runtime event switch, moved out of App. Dependencies arrive through a
/// getter: the handler runs long after render, so it may read values declared
/// anywhere in the component body.
export function useRuntimeEventHandler(getDeps: () => RuntimeEventDeps) {
  return (ev: WsEvent) => {
    const {
      streamingRef,
      reasoningRef,
      setStreaming,
      setReasoningStream,
      setItems,
      foregroundSessionIdRef,
      sessionId,
      setCompacting,
      setRetryInfo,
      setStopping,
      setConnected,
      setModel,
      setMode,
      setWorkspaceTrustRequest,
      setWorkspace,
      setRunning,
      lastAnswerRef,
      turnFilesRef,
      setStepInfo,
      setUsage,
      setTodo,
      unattendedRef,
      stoppedByUserRef,
      tr,
      humanT,
      refreshSessions,
      refreshArtifacts,
      recordArtifactUpdate,
      drainQueue,
      notifyTurnDone,
      newId,
      FILE_WRITE_TOOLS,
      setComposerNotice,
      activeRunRef,
      finalizeAutomationRun,
    } = getDeps();
      const d = ev.payload || {};
      // An interrupted/errored turn never emits assistant_message, so its streamed partial
      // would otherwise live only in the ephemeral buffer until the next turn_start wipes it
      // (owner-hit 2026-07-22). Promote it to a durable transcript item — the engine persists
      // the same text server-side, so the live view and a session reload now agree.
      const flushPartialStream = () => {
        const partial = streamingRef.current;
        const thinking = reasoningRef.current;
        if (!partial && !thinking) return;
        setStreaming("");
        setReasoningStream("");
        setItems((p) => [
          ...p,
          {
            kind: "assistant",
            text: partial,
            ts: Date.now() / 1000,
            ...(thinking ? { reasoning: thinking } : {}),
          },
        ]);
      };
      // Any engine event after `compacting` means the summarizer finished (compacted /
      // silent no-op / failure prompt) — the transient must never outlive it.
      // Closing a session socket does not stop its server-side turn. Its remaining events may
      // still arrive during the hand-off, so only the currently visible session may mutate the
      // shared transcript state.
      if (foregroundSessionIdRef.current !== sessionId) return;
      if (ev.type !== "compacting") setCompacting(false);
      if (ev.type !== "error" && ev.type !== "ready" && ev.type !== "inbound") setRetryInfo(null);
      if (ev.type === "turn_done" || ev.type === "interrupted" || ev.type === "turn_start") setStopping(false);
      switch (ev.type) {
        case "ready":
          setConnected(true);
          if (d.model) setModel(d.model);
          if (d.mode) setMode(d.mode);
          if (d.command_trust?.required) setWorkspaceTrustRequest(d.command_trust);
          // Delta: adopt the server-provisioned scratch dir (only when we don't already have one).
          if (d.workspace) setWorkspace((cur) => cur || d.workspace);
          break;
        case "turn_start":
          setRunning(true);
          lastAnswerRef.current = "";
          turnFilesRef.current = [];
          setStepInfo(null);
          setStreaming("");
          setReasoningStream("");
          // The runtime has stored the user message by now: give the local echo its raw-message
          // index so Edit works during the run, not only after it ends.
          getSessionMessages(sessionId)
            .then((ms) => {
              if (foregroundSessionIdRef.current !== sessionId) return;
              const persisted = itemsFromMessages(ms);
              setItems((p) => withUserIndexes(p, persisted));
            })
            .catch(() => {});
          // Background-delivered turns (channel message, self-wake, durable resume) have no local
          // send(), so the triggering message isn't in `items` yet — surface it. A connector message
          // carries a structured `source` → render a rich card; otherwise show a plain user item.
          // Foreground turns already appended it in send(); skip the duplicate.
          if (d.source?.connector) {
            const src = d.source as MessageSource;
            setItems((p) => {
              const last = p[p.length - 1];
              return last && last.kind === "connector" && last.source.ts === src.ts && last.source.text === src.text
                ? p
                : [...p, { kind: "connector", source: src }];
            });
          } else if (typeof d.input === "string" && d.input) {
            // `display` (force-run) is the user's literal "/name …" line; the framed
            // `input` is model-facing. Surface/dedupe on what the user actually sees.
            const shown = (typeof d.display === "string" && d.display) || (d.input as string);
            setItems((p) => {
              const last = p[p.length - 1];
              return last && last.kind === "user" && last.text === shown
                ? p
                : [...p, { kind: "user", text: shown, ts: Date.now() / 1000 }];
            });
          }
          break;
        case "assistant_delta":
          setStreaming((s) => s + (d.text || ""));
          break;
        case "reasoning_delta":
          setReasoningStream(reasoningRef.current + (d.text || ""));
          break;
        case "assistant_message": {
          if (d.text) lastAnswerRef.current = String(d.text);
          if (d.usage) setUsage((u) => addTurnUsage(u, d.usage));
          // The event's reasoning is authoritative (covers background-delivered turns);
          // the local buffer is the fallback for older servers.
          const reasoning = d.reasoning || reasoningRef.current;
          if (d.text || reasoning)
            setItems((p) => [
              ...p,
              {
                kind: "assistant",
                text: d.text || "",
                ts: Date.now() / 1000,
                ...(reasoning ? { reasoning } : {}),
              },
            ]);
          setStreaming(""); // finalized into items (or empty tool-only turn)
          setReasoningStream("");
          break;
        }
        case "tool_proposed": {
          const line = resolveHumanLine(humanizeTool(d.name, d.arguments), humanT);
          setStepInfo({
            label: `${line.pre ?? ""}${line.obj ?? ""}${line.post ?? ""}`.trim(),
          });
        }
          if (d.name === "todo_write" && (d.arguments?.todos || d.arguments?.items))
            setTodo(normalizeTodos(d.arguments.todos ?? d.arguments.items));
          setItems((p) => [
            ...p,
            { kind: "tool", id: typeof d.tool_call_id === "string" && d.tool_call_id ? d.tool_call_id : newId(), name: d.name, args: d.arguments, status: "…" },
          ]);
          break;
        case "tool_started":
          setItems((p) => markToolStart(p, d.tool_call_id, d.at_ms));
          break;
        case "permission_required":
          // Unattended → the backend parked it in the Inbox; don't also surface a live card.
          if (unattendedRef.current) break;
          setItems((p) => [
            ...p,
            {
              kind: "approval",
              name: d.name,
              args: d.arguments,
              reason: d.reason,
              category: d.category,
              standingTarget: d.standing_target || undefined,
            },
          ]);
          break;
        case "directory_requested":
          if (unattendedRef.current) break;
          setItems((p) => [
            ...p,
            { kind: "dirreq", reason: d.reason || "", path: d.path || "", writable: !!d.writable },
          ]);
          break;
        case "plan_proposed":
          if (unattendedRef.current) break;
          setItems((p) => [...p, { kind: "planreq", plan: d.plan || "" }]);
          break;
        case "question_requested":
          // ask_user in an attended session — answered inline (not routed to the Inbox).
          setItems((p) => [
            ...p,
            {
              kind: "question",
              question: d.question || "",
              options: d.options || [],
              allow_text: d.allow_text !== false,
              multi: !!d.multi,
              header: d.header || "",
              questions: d.questions || [],
            },
          ]);
          break;
        case "artifact_updated":
          recordArtifactUpdate(d);
          break;
        case "tool_finished":
          setStepInfo(null);
          setItems((p) => {
            const preview =
              d.result_preview || d.reason || (typeof d.result === "string" ? d.result : d.result == null ? undefined : JSON.stringify(d.result));
            const updated = finishToolCall(p, {
              id: d.tool_call_id,
              name: d.name,
              status: d.error ? "error" : "ok",
              preview,
              hidden: d.display?.hidden_by_filters,
              standingRule: d.standing_rule,
              atMs: d.at_ms,
            });
            if (d.error || d.name !== "memory_propose") return updated;
            // A memory suggestion is asked about right in the conversation, outside the collapsed steps.
            const call = [...updated].reverse().find((it) => it.kind === "tool" && it.name === "memory_propose");
            const suggestion = call?.kind === "tool" ? memorySuggestionFrom(d.name, call.args, preview) : null;
            if (!suggestion || updated.some((it) => it.kind === "memory_suggestion" && it.candidateId === suggestion.candidateId))
              return updated;
            return [...updated, suggestion];
          });
          // Refresh the right rail when something it shows may have changed: browser state, or a
          // file write that should appear under Artifacts immediately (not only after the turn).
          if (String(d.name || "").startsWith("browser_") || FILE_WRITE_TOOLS.has(d.name)) {
            refreshArtifacts();
          }
          break;
        case "turn_end":
          if (d.status === "max_iterations_exceeded")
            setItems((p) => [...p, { kind: "notice", tone: "warn", text: "Stopped: max iterations reached." }]);
          if (d.status === "tool_budget_exceeded")
            setItems((p) => [...p, { kind: "notice", tone: "warn", text: "Stopped: tool call limit for this run reached." }]);
          break;
        case "model_changed":
          // Mid-session switch (server-applied): update the header fact and drop the
          // persisted marker into the live transcript (replay renders it from history).
          // `modelSwitchModel` mirrors the replay path so the notice localizes at render
          // in both the live and the reloaded view (raw d.text stays on the item).
          if (d.model) setModel(d.model);
          setItems((p) => [
            ...p,
            {
              kind: "notice",
              tone: "info",
              text: d.text || "Model switched",
              ...(d.model ? { modelSwitchModel: String(d.model) } : {}),
            },
          ]);
          break;
        case "memory_saved":
          // §5.1 save notice — inline in the transcript, where the user is already
          // looking and where it keeps until they act (a corner toast disappeared
          // before it could be read or undone — owner-hit 2026-07-28). Summary is the
          // friendly one-liner; content is the fallback when the model skipped it.
          setItems((p) => [
            ...p,
            {
              kind: "memory",
              id: Number(d.id),
              text: String(d.summary || d.content || ""),
              // Present when an existing memory was edited rather than added — the
              // notice says so, and Undo restores this text instead of deleting.
              ...(d.previous ? { previous: String(d.previous) } : {}),
            },
          ]);
          announceMemoryChanged(); // Settings ▸ Memory, if open, is now stale
          break;
        case "compacting":
          setCompacting(true);
          break;
        case "compacted":
          // Compaction summarizes model context without modifying the stored transcript.
          setItems((p) => [...p, { kind: "notice", tone: "info", text: d.text || "Context compacted" }]);
          break;
        case "notice":
          // A plain runtime line (e.g. the model cannot take tools): information, never an error.
          setItems((p) => [...p, { kind: "notice", tone: "info", text: String(d.text || "") }]);
          break;
        case "interrupted":
          flushPartialStream();
          setItems((p) => [
            ...interruptActiveTools(p),
            { kind: "notice", tone: "warn", text: "Interrupted." },
          ]);
          break;
        case "error":
          // A transient failure the runtime retries by itself is progress, not an outcome: show
          // "connecting, attempt N" in the status bar and keep the transcript free of errors.
          if (d.terminal === false) {
            setRetryInfo({ attempt: Number(d.attempt) || 2, max: Number(d.max_attempts) || Number(d.attempt) || 2 });
            // The retried request thinks again from the start. Its failed attempt's partial thinking is
            // dropped, so the one disclosure shows the attempt that produced the answer (as a reload does).
            setReasoningStream("");
            break;
          }
          setRetryInfo(null);
          setStepInfo(null);
          setStopping(false);
          flushPartialStream();
          setItems((p) => [
            ...p,
            { kind: "notice", tone: "warn", text: "Error: " + (d.error || "unknown"), retriable: true },
          ]);
          break;
        case "input_rejected":
          if (/attachment/i.test(String(d.error || ""))) {
            setComposerNotice(tr("composer.attachmentRejected"));
          } else {
            setItems((p) => [
              ...p,
              { kind: "notice", tone: "warn", text: d.error || "That message was rejected." },
            ]);
          }
          break;
        case "turn_done":
          setRunning(false);
          setStepInfo(null);
          // A run that ended on its own hands over to the next queued message; one the user
          // stopped does not (the queue stays for them to send, change or drop).
          if (stoppedByUserRef.current === sessionId) stoppedByUserRef.current = null;
          else drainQueue();
          notifyTurnDone();
          refreshSessions();
          // Re-pull the persisted thread: optimistic local items (the just-sent user
          // bubble, streamed texts) carry no raw-message index, so Edit/Retract would
          // stay unavailable until a full reload. The server is authoritative now.
          getSessionMessages(sessionId)
            .then((ms) => {
              if (foregroundSessionIdRef.current === sessionId) setItems(itemsFromMessages(ms));
            })
            .catch(() => {});
          // Catch-all artifact refresh: files created via shell or on a brand-new session (whose
          // record only exists after the first save) appear once the turn completes.
          refreshArtifacts();
          // Finalize a manual run after its first turn completes (mark it ok in history).
          {
            const ar = activeRunRef.current;
            if (ar && ar.sessionId === sessionId) {
              activeRunRef.current = null;
              finalizeAutomationRun(ar.taskId, ar.runId).catch(() => {});
            }
          }
          break;
      }
  };
}
