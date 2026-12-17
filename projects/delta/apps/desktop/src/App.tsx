import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import {
  finalizeAutomationRun,
  getHealth,
  getSessionMessages,
  announceAutomationsChanged,
  announceMemoryChanged,
  connectEvents,
  deleteMemory,
  updateMemory,
  deleteSession,
  getRuntimeState,
  runAutomation,
  setSessionFlags,
  Session,
  type WorkspaceCommandTrust,
  getExtensions,
} from "./api";
import type {
  Item,
  SessionUsage,
  TodoItem,
} from "./types";
import { I18nProvider } from "@delta/i18n/I18nContext";
import { WorkspaceContext } from "./workspaceContext";
import { dictionaries } from "@delta/i18n/dictionaries";
import { en, type TranslationKey } from "@delta/i18n/en";
import { turnToolNames, itemsFromMessages } from "./itemsFromMessages";
import { emptyUsage } from "./usage";
import { streamMode } from "./streamGate";
import { InboxItemCard } from "./components/InboxItemCard";
import { isTauri, platformOS, startWindowDrag } from "./tauri";
import { setThemePref } from "./theme";
import { shouldShowOverlay } from "./overlay";
import { Icon } from "./components/Icon";
import { EdgeTab } from "./components/EdgeTab";
import { Sidebar } from "./components/Sidebar";
import { MainTopbar } from "./components/app/MainTopbar";
import { Composer } from "./components/Composer";
import type { UiExtensionPanel } from "./components/ComposerUiExtensions";
import { Transcript } from "./components/Transcript";
import { Markdown, OPEN_ARTIFACT_EVENT } from "./components/Markdown";
import { buildCompletionNotice, showCompletionNotice, type CompletionFile } from "./completionNotice";
import { SessionIntro } from "./components/SessionIntro";
import { Onboarding } from "./components/Onboarding";
import { ScheduledView } from "./components/ScheduledView";
import { RightRail } from "./components/RightRail";
import { TraceLogsPanel } from "./components/TraceLogsPanel";
import { IntegrationsView } from "./components/IntegrationsView";
import { SettingsView } from "./components/SettingsView";
import { AuditView } from "./components/AuditView";
import { StatisticsView } from "./components/StatisticsView";
import { InboxView } from "./components/InboxView";
import { ApprovalCard } from "./components/ApprovalCard";
import { ApprovalModal, useEgressLevel, useDialogPref, usesApprovalModal } from "./components/ApprovalModal";
import { DirectoryRequestCard } from "./components/DirectoryRequestCard";
import { PlanCard } from "./components/PlanCard";
import { WorkspaceTrustPrompt } from "./components/WorkspaceTrustPrompt";
import { EgressChoice } from "./components/EgressChoice";
import { CENTER_MIN_WIDTH } from "./components/ColumnResizer";
import { LiveRunStatus, WaitingForAgent } from "./components/LiveRunStatus";
import { useColumnLayout } from "./features/layout/useColumnLayout";
import { useViewport } from "./features/layout/viewport";
import { useEscapeDismiss } from "./features/layout/useEscapeDismiss";
import { useStreamFollow } from "./features/transcript/useStreamFollow";
import { useRuntimeEvents } from "./features/session/useRuntimeEvents";
import { useResumableRun } from "./features/session/useResumableRun";
import { useForegroundLiveness } from "./features/session/useForegroundLiveness";
import { useComposerActions } from "./features/composer/useComposerActions";
import { useInboxNavigation } from "./features/session/useInboxNavigation";
import { useApprovalResponses } from "./features/session/useApprovalResponses";
import { useMessageQueue } from "./features/composer/useMessageQueue";
import { useSessionInbox } from "./features/session/useSessionInbox";
import { useAppBoot } from "./features/boot/useAppBoot";
import { useLiveStream } from "./features/session/useLiveStream";
import { useSessionIdentity } from "./features/session/useSessionIdentity";
import { useModelSettings } from "./features/settings/useModelSettings";
import { useSessions } from "./features/session/useSessions";
import { useArtifactSurface } from "./features/session/useArtifactSurface";
import { useInterrupt } from "./features/session/useInterrupt";
import { useTranscriptEditing } from "./features/session/useTranscriptEditing";

const newId = () => {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID().slice(0, 12);

  // Older WebViews may not expose randomUUID, but getRandomValues is still a
  // cryptographically secure source. Six bytes preserve the existing 12-char ID size.
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
};

// Tools whose success means a new/changed file should show up under Artifacts right away.
const FILE_WRITE_TOOLS = new Set(["write_file", "apply_patch", "apply_unified_diff", "replace_in_file"]);

export function App() {
  const {
    locale,
    setLocale,
    model,
    setModel,
    models,
    modelLabels,
    modelContextWindows,
    hasContextBar,
    isModelReady,
    loadSettings,
  } = useModelSettings();
  // App hosts the I18nProvider, so its own shell strings resolve straight from the locale's
  // dictionary (mirrors useI18n().t with no fallback: keys are required in both locales).
  const tr = (key: TranslationKey, vars?: Record<string, string | number>): string => {
    const text: string = dictionaries[locale][key] ?? en[key];
    return vars ? text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m)) : text;
  };
  // Translator in the shape `humanize` expects (key, vars, English fallback).
  const humanT = (key: string, vars?: Record<string, string | number>, fallback?: string): string => {
    const text: string = (dictionaries[locale] as Record<string, string>)[key] ?? fallback ?? key;
    return vars ? text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m)) : text;
  };
  // A finished task is easy to miss when the window is in the background: say so, once.
  // What the turn just produced, for the notification: its last answer and the finished files.
  const lastAnswerRef = useRef("");
  const turnFilesRef = useRef<CompletionFile[]>([]);
  const notifyTurnDone = () => {
    try {
      if (typeof Notification === "undefined" || !document.hidden) return;
      showCompletionNotice(
        buildCompletionNotice({ answer: lastAnswerRef.current, files: turnFilesRef.current, t: (key, vars) => tr(key as TranslationKey, vars) }),
        (path) => window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path } })),
      );
    } catch {
      // Notifications are a convenience; never let them break the run.
    }
  };
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const [workspaceTrustRequest, setWorkspaceTrustRequest] =
    useState<WorkspaceCommandTrust | null>(null);
  // No hardcoded vendor/model default — the active model rides on the server-provided health
  // (`getHealth().then(h => setModel(h.model))`) and on Settings ▸ Models. An empty default
  // keeps the composer's "No model connected" chip honest until one resolves.
  // Per-session token usage: rebuilt from the transcript on session load,
  // accumulated live from assistant_message events, reset with the transcript.
  const [usage, setUsage] = useState<SessionUsage>(emptyUsage());
  const [mode, setMode] = useState("interactive");
  const [isConnected, setConnected] = useState(false);
  const [isRunning, setRunning] = useState(false);
  // Ref mirror of `isRunning` for async flows (Edit-while-running waits for the stop to land).
  const isRunningRef = useRef(false);
  useEffect(() => {
    isRunningRef.current = isRunning;
  }, [isRunning]);
  // When the current turn started, for the "Processed m分ss秒" line. Kept while the turn runs and
  // cleared when it ends; a turn re-attached mid-run starts counting from when we noticed it.
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null);
  useEffect(() => {
    setTurnStartedAt((started) => (isRunning ? started ?? Date.now() : null));
  }, [isRunning]);
  // Set from Stop until the run actually ends, so the button answers at once.
  const [isStopping, setStopping] = useState(false);
  // Provider failure the runtime is retrying on its own: "connecting, attempt N of M". Cleared by
  // whatever the run does next, so it never outlives the wait.
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; max: number } | null>(null);
  // The tool call in progress, as one line: "Read report.xlsx".
  const [stepInfo, setStepInfo] = useState<{ label: string } | null>(null);
  // The runtime's answer to "can this session resume an interrupted run?" (it decides; the UI asks).
  // Show compaction until the runtime emits its next event.
  const [isCompacting, setCompacting] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  // Resolved approval decisions per session, kept for this app run. A finished turn re-reads its
  // history, and history does not carry approvals, so the Permissions rail reads them from here.
  const [approvalLog, setApprovalLog] = useState<Record<string, Item[]>>({});
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const {
    streaming,
    setStreaming,
    streamingRef,
    reasoningStream,
    setReasoningStream,
    reasoningRef,
  } = useLiveStream();
  const [todo, setTodo] = useState<TodoItem[]>([]);
  const {
    sessions,
    setSessions,
    refreshSessions,
    reasoningOverrides,
    renameConversation,
    togglePinned,
    setSessionReasoning,
  } = useSessions();
  const { sessionId, activateSession, foregroundSessionIdRef, selectSession } =
    useSessionIdentity({
      newId,
      workspace,
      showSession: () => setSurface("session"),
      setTodo,
      setStreaming,
      setRunning,
      setWorkspace,
      setBranch,
      setItems,
      setUsage,
    });
  // Tie an automation-run session to its task; missing metadata still permits a generic banner.
  const [runContext, setRunContext] = useState<{ id: string; title: string } | null>(null);
  // Clear the selected automation on navigation so deleted tasks cannot reopen.
  const [scheduledOpenId, setScheduledOpenId] = useState<string | null>(null);
  // Which Settings section the full-page Settings surface opens on (§ Settings-as-page).
  const [settingsTab, setSettingsTab] = useState<
    "appearance" | "models" | "privacy" | "skills" | "extensions" | "agents" | "experience" | "voice" | "memory"
  >("appearance");
  const openSettings = (
    tab: "appearance" | "models" | "privacy" | "skills" | "extensions" | "agents" | "experience" | "voice" | "memory" = "appearance",
  ) => {
    setSettingsTab(tab);
    setSurface("settings");
  };
  // Whether the default model's provider is actually configured (any provider). Drives the
  // composer's "No model connected" chip. Default true so we don't flash the chip before settings
  // load; corrected by loadSettings.
  const [surface, setSurface] = useState<
    "session" | "scheduled" | "integrations" | "audit" | "inbox" | "statistics" | "settings"
  >("session");
  // Approval dialog inputs: the default egress level (re-read when Settings closes) and the preference.
  const egressLevel = useEgressLevel(surface);
  const [importantOps] = useDialogPref();
  // A remembered Scheduled-detail target must not outlive the surface (see the
  // scheduledOpenId comment above): nav re-entry lands on the list, never a
  // possibly-deleted automation's dead detail.
  useEffect(() => {
    if (surface !== "scheduled") setScheduledOpenId(null);
  }, [surface]);
  const { artifactTraces, browserRefreshKey, recordArtifactUpdate, refreshArtifacts } =
    useArtifactSurface({ sessionId, turnFilesRef });
  const {
    navCollapsed,
    isNavPeek,
    setNavPeek,
    navWidth,
    setNavWidth,
    railWidth,
    setRailWidth,
    artifactRailWidth,
    setArtifactRailWidth,
    isArtifactOpen,
    isRailHidden,
    setRailHidden,
    toggleNav,
    closeNav,
    onArtifactPreview,
  } = useColumnLayout();
  // Narrow shells show the sidebar and the rail as overlays: Escape or the backdrop closes them.
  const viewport = useViewport();
  const isSidebarOverlay = viewport.isNarrow && !navCollapsed;
  const isRailOverlay = viewport.isCompact && !isRailHidden && surface === "session";
  const dismissOverlays = useCallback(() => {
    if (isSidebarOverlay) closeNav();
    if (isRailOverlay) setRailHidden(true);
  }, [isSidebarOverlay, isRailOverlay, closeNav, setRailHidden]);
  useEscapeDismiss(isSidebarOverlay || isRailOverlay, dismissOverlays);
  // startNewSession is declared further down; the handler reads it through a ref.
  const newTaskRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleNav();
      }
      // ⌘/Ctrl+N — new task. ⌘/Ctrl+Shift+L — flip light/dark (Auto becomes an explicit pin).
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        newTaskRef.current();
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        setThemePref(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
      }
      // Cmd/Ctrl+, opens Settings.
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setSurface("settings");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleNav]);
  // Artifact traces per session, filled by `artifact_updated` frames for the Trace Logs panel.
  // Bumping the key opens and focuses Access; callers also show the rail.
  const [accessKey, setAccessKey] = useState(0);
  const openAccess = () => {
    setRailHidden(false);
    setAccessKey((k) => k + 1);
  };
  // Show the rail before opening an artifact from the transcript.
  useEffect(() => {
    const show = () => setRailHidden(false);
    window.addEventListener("delta-open-artifact", show);
    return () => window.removeEventListener("delta-open-artifact", show);
  }, []);
  // A pending composer prefill (text + attachments) pushed from the session start panel.

  // Pending Inbox items for the ACTIVE session and its Unattended flag.
  const {
    sessionInbox,
    isUnattended,
    unattendedRef,
    toggleUnattended,
    resolveSessionInbox,
    dropSessionInbox,
  } = useSessionInbox({
    surface,
    sessionId,
    browserRefreshKey,
    onResolved: () => refreshSessions(),
  });
  // The desktop tray's "Settings" item dispatches this on the window.
  useEffect(() => {
    const open = () => openSettings("appearance");
    window.addEventListener("delta:open-settings", open);
    return () => window.removeEventListener("delta:open-settings", open);
  }, []);

  // "Run setup again" (from Settings) re-opens the wizard.
  useEffect(() => {
    const open = () => {
      setOnboarding(true);
    };
    window.addEventListener("delta:open-onboarding", open);
    return () => window.removeEventListener("delta:open-onboarding", open);
  }, []);

  const sessionRef = useRef<Session | null>(null);
  // A prompt to auto-send once the next session connects (used by "Run now").
  const pendingPromptRef = useRef<string | null>(null);
  // The in-flight manual run to finalize after its first turn ({taskId, runId, sessionId}).
  const activeRunRef = useRef<{ taskId: string; runId: string; sessionId: string } | null>(null);


  const {
    isBooting,
    isOnboarding,
    setOnboarding,
    isEgressUnchosen,
    setEgressUnchosen,
    hasResumedExisting,
    isUiReady,
  } = useAppBoot({
    activateSession,
    loadSettings: () => loadSettings(),
    isConnected,
    setSessions,
    setWorkspace,
    setBranch,
    setItems,
    setUsage,
    setModel,
  });


  // Open Settings → Configure Models (from the composer's "No model connected" chip).
  const openModelSetup = () => openSettings("models");

  // Leaving Settings: pick up model changes for the composer.
  useEffect(() => {
    if (surface !== "settings") loadSettings();
  }, [surface]);

  useEffect(() => {
    loadSettings();
  }, []);


  useForegroundLiveness({ isRunning, foregroundSessionIdRef, setRunning });

  // Reconnect when the workspace or task changes.
  useEffect(() => {
    if (isBooting) return; // wait until boot/resume settles the session before connecting
  const handleEvent = useRuntimeEvents(() => ({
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
  }));

    const session = new Session(sessionId, workspace || "", {
      onEvent: handleEvent,
      onGap: () => {
        // The Rust Core persists authoritative transcript messages before emitting them.
        // A dropped Tauri event cannot be replayed from the live stream, so rebuild
        // from the Core rather than silently continuing from an incomplete view.
        void getSessionMessages(sessionId)
          .then((messages) => {
            if (foregroundSessionIdRef.current === sessionId) {
              setItems(itemsFromMessages(messages));
            }
          })
          .catch((error) => console.warn("Could not restore session after an event gap", error));
        void getRuntimeState(sessionId)
          .then(({ active }) => {
            if (foregroundSessionIdRef.current === sessionId) setRunning(active);
          })
          .catch(() => {});
      },
      onOpen: () => {
        if (foregroundSessionIdRef.current !== sessionId) return;
        setConnected(true);
        // A turn outlives the socket that started it: switching conversations only
        // detaches the foreground view, the runtime keeps running. Re-attaching to a
        // session that is mid-turn must therefore render it as running — the
        // `turn_start` that would normally set this was emitted while we were away.
        void getRuntimeState(sessionId)
          .then(({ active }) => {
            if (foregroundSessionIdRef.current !== sessionId) return;
            if (active) setRunning(true);
          })
          .catch(() => {});
        // Auto-send the task prompt once a "Run now" session connects.
        const p = pendingPromptRef.current;
        if (p) {
          pendingPromptRef.current = null;
          setItems((prev) => [...prev, { kind: "user", text: p, ts: Date.now() / 1000 }]);
          sessionRef.current?.userMessage(p);
        }
      },
      onClose: () => {
        if (foregroundSessionIdRef.current === sessionId) setConnected(false);
      },
    });
    sessionRef.current = session;
    return () => {
      session.close();
      if (sessionRef.current === session) sessionRef.current = null;
    };
    // NOTE: `workspace` is intentionally NOT a dependency. Every real workspace change
    // (pick folder, select/switch session, new session) is paired with a `sessionId`
    // change, so the socket still reconnects when it should. The one workspace-only change
    // is the `ready` handler adopting the server's provisioned Delta scratch dir — listing
    // `workspace` here made that adoption tear down and rebuild the socket immediately after
    // first connect, dropping the user's first message (the "send twice" bug). The scratch
    // dir is deterministic from `sessionId` server-side, so skipping that reconnect is safe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isBooting, sessionId, refreshSessions]);

  // Stream-following (FB-004): auto-scroll only while the user is at the bottom; the hook owns
  // the scroll refs and the jump-to-latest state.
  const { scrollRef, isFollowing, followLatest, handleScroll } = useStreamFollow(sessionId, items, streaming);

  const stoppedByUserRef = useRef<string | null>(null);

  const { composerPrefill, send, prefillComposer } = useComposerActions({
    model,
    sessionRef,
    isRunningRef,
    stoppedByUserRef,
    followLatest,
    setItems,
    setComposerNotice,
  });
  const { queue, queueMessage, removeQueued, interjectQueued, drainQueue } = useMessageQueue({
    sessionId,
    isRunning,
    send,
    newId,
  });
  // ChatGPT's "continue in the main thread": a side conversation is where a plan gets
  // refined, but the work still belongs to the task conversation. Carry the conclusion
  // over as an EDITABLE PREFILL — never an automatic send. What was discussed is context
  // for the next turn, not a command, and silently firing a turn on the user's behalf
  // would take the decision out of their hands.
  const sendToMain = (text: string) => {
    const quoted = text
      .split(/\r?\n/)
      .map((line) => (line.trim() ? "> " + line : ">"))
      .join("\n")
      .slice(0, 4000);
    prefillComposer(quoted + "\n\n", undefined);
  };
  // The sidebar row version of the same gesture: carry the CONCLUSION of a side
  // conversation — its last assistant answer — into the task conversation. Read from the
  // persisted thread rather than the live transcript, because that conversation is not
  // open; a row with no answer yet carries nothing and says nothing rather than
  // prefilling an empty quote.
  const carryToTask = (id: string) => {
    void getSessionMessages(id)
      .then((messages) => {
        const last = [...messages].reverse().find((m) => m.role === "assistant" && m.content);
        const text = typeof last?.content === "string" ? last.content.trim() : "";
        if (text) sendToMain(text);
      })
      .catch(() => {});
  };
  const { approve, respondPlan, respondDirectory, answerQuestion } = useApprovalResponses({
    items,
    sessionId,
    sessionRef,
    setItems,
    setApprovalLog,
    dropSessionInbox,
    setMode,
  });
  const interrupt = useInterrupt({
    sessionId,
    sessionRef,
    foregroundSessionIdRef,
    stoppedByUserRef,
    isStopping,
    setStopping,
    setRunning,
    setItems,
    onFailed: () => setComposerNotice(tr("composer.stopFailed")),
  });
  const { canResume, resume } = useResumableRun({
    sessionId,
    isRunning,
    items,
    sessionRef,
    setRunning,
  });
  const retry = () => {
    // Optimistic running: turn_start confirms; a rejected retry still ends in turn_done.
    setRunning(true);
    sessionRef.current?.retry();
  };
  const changeMode = (m: string) => {
    setMode(m);
    sessionRef.current?.setMode(m);
  };
  const changeModel = (m: string) => {
    if (isRunning) return; // the server refuses mid-turn rebinds — don't let the header lie
    setModel(m);
    sessionRef.current?.setModel(m);
  };

  const startNewSession = () => {
    setSurface("session"); // return to the conversation view if we were on a sub-view
    setItems([]);
    setUsage(emptyUsage());
    setStreaming("");
    setTodo([]);
    setRunning(false);
    // Every task gets its own native workspace. The runtime adopts/provisions it on connect.
    setWorkspace(null);
    setBranch(null);
    activateSession(newId());
  };
  newTaskRef.current = startNewSession;
  // Inbox → task: the item carries its native workspace, so open it directly.
  // Scheduled runs show a five-second toast via /ws/events; View run opens the live session.
  const [runToast, setRunToast] = useState<{
    title: string; sessionId: string; workspace: string; time: string;
  } | null>(null);
  useEffect(() => {
    const stop = connectEvents((msg) => {
      if (msg.type !== "automation_run_started") return;
      const d = msg.payload as Record<string, string>;
      setRunToast({
        title: d.task_title || "Automation",
        sessionId: d.session_id || "",
        workspace: d.workspace || "",
        time: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
      });
      announceAutomationsChanged(); // the Scheduled band's badge is now stale
    });
    return stop;
  }, []);
  useEffect(() => {
    if (!runToast) return;
    const t = window.setTimeout(() => setRunToast(null), 5000);
    return () => window.clearTimeout(t);
  }, [runToast]);

  // MEMORY-SPEC §5.1: undo a write the transcript just announced. A new memory is
  // deleted; an EDIT is rolled back to its previous text (deleting there would throw
  // away whatever the memory already held). The notice confirms in place either way.
  const undoMemorySave = async (id: number, previous?: string) => {
    if (previous) await updateMemory(id, previous).catch(() => {});
    else await deleteMemory(id).catch(() => {});
    announceMemoryChanged();
    setItems((p) =>
      p.map((it) => (it.kind === "memory" && it.id === id ? { ...it, undone: true } : it)),
    );
  };


  const { openInboxSession, openInboxArtifact } = useInboxNavigation({
    surface,
    sessionId,
    isRailHidden,
    selectSession,
    setRailHidden,
  });
  const [uiExtensionPanels, setUiExtensionPanels] = useState<UiExtensionPanel[]>([]);
  useEffect(() => {
    getExtensions()
      .then((rows) =>
        setUiExtensionPanels(
          rows.flatMap((row) =>
            (row.ui ?? [])
              .filter((panel) => panel.slot === "composer_action")
              .map((panel) => ({ ...panel, source: row.source })),
          ),
        ),
      )
      .catch(() => {});
  }, [browserRefreshKey]);
  const { editMessage, regenerateReply, branchFromAnswer, undoFiles, restoreVersion } =
    useTranscriptEditing({
      sessionId,
      isRunning,
      isRunningRef,
      foregroundSessionIdRef,
      interrupt,
      prefillComposer,
      setItems,
      send,
      sessions,
      tr,
      refreshSessions,
      selectSession,
      refreshArtifacts,
    });
  const toggleArchived = async (id: string, isArchived: boolean) => {
    await setSessionFlags(id, { archived: isArchived });
    refreshSessions();
    // Archiving the open chat: leave it and start fresh (it moves to the Archived section).
    if (isArchived && id === sessionId) {
      setItems([]);
      setUsage(emptyUsage());
      setStreaming("");
      setTodo([]);
      setRunning(false);
      activateSession(newId());
    }
  };
  const deleteConversation = async (id: string) => {
    const res = await deleteSession(id);
    if (!res.ok) return;
    refreshSessions();
    if (id === sessionId) {
      setItems([]);
      setUsage(emptyUsage());
      setStreaming("");
      setTodo([]);
      setRunning(false);
      activateSession(newId());
    }
  };

  // "Run now": prepare a manual run, open its session, and auto-send the task so the agent
  // runs LIVE in the main view; finalize it in history once the first turn finishes.
  const openRunSession = (
    sessionId: string,
    ws: string,
    task?: { id: string; title: string },
  ) => {
    setRunContext(task ?? null);
    setSurface("session");
    selectSession(sessionId, ws);
  };
  const runTaskNow = async (taskId: string, title?: string) => {
    const r = await runAutomation(taskId);
    if (!r || !r.ok) return;
    pendingPromptRef.current = r.prompt;
    activeRunRef.current = { taskId, runId: r.run_id, sessionId: r.session_id };
    openRunSession(r.session_id, r.workspace, { id: taskId, title: title || "" });
  };

  const idle = items.length === 0 && !streaming;
  const pendingApproval = [...items].reverse().find((i) => i.kind === "approval" && !i.resolved);
  // The dialog takes the consequential approvals on the conversation surface; all others stay inline.
  const modalApproval =
    surface === "session" && !isUnattended && pendingApproval?.kind === "approval" && usesApprovalModal(pendingApproval, { egressLevel, importantOps })
      ? pendingApproval
      : undefined;
  const pendingDirReq = [...items].reverse().find((i) => i.kind === "dirreq" && !i.resolved);
  const pendingPlan = [...items].reverse().find((i) => i.kind === "planreq" && !i.resolved);
  const pendingQuestion = [...items].reverse().find((i) => i.kind === "question" && !i.resolved);
  const isAwaitingUser = !!(pendingApproval || pendingDirReq || pendingPlan || pendingQuestion);
  const activeInfo = sessions.find((s) => s.session_id === sessionId);
  const activeTitle = activeInfo?.title || tr("nav.newSession");

  // The right rail is only laid out on the session surface, and only while it is not hidden.
  const railVisible = surface === "session" && !isRailHidden;
  // The width the right rail takes now: the artifact panel's own width, or the rail's.
  const railPx = isArtifactOpen ? (artifactRailWidth ?? window.innerWidth * 0.62) : railWidth;
  const railCssWidth = isArtifactOpen && artifactRailWidth === null ? "62vw" : `${railPx}px`;
  // Each side column may grow until the other one plus the centre column's minimum fill the window.
  const maxNavWidth = () => window.innerWidth - (railVisible ? railPx : 0) - CENTER_MIN_WIDTH;
  const maxRailWidth = () => window.innerWidth - (navCollapsed ? 0 : navWidth) - CENTER_MIN_WIDTH;

  const desktop = isTauri();
  // Dev-only: `?overlay=1` simulates the desktop overlay layout in the browser (adds the
  // tauri-overlay class + draws fake traffic lights at the real position) so the top-left can be
  // tuned in the preview without a DMG build. Never active in the real app (isTauri() short-circuits).
  const simOverlay = !desktop && new URLSearchParams(window.location.search).has("overlay");
  // The macOS title-bar overlay needs insets; native Windows/Linux bars do not.
  const overlay = shouldShowOverlay(desktop, platformOS(), simOverlay);
  const beginWindowDrag = (event: PointerEvent) => {
    if (!desktop || event.button !== 0) return;
    startWindowDrag();
  };

  if (isBooting || !isUiReady) {
    return (
      <div className={"app boot-splash" + (overlay ? " tauri-overlay" : "")}>
        {/* overlay (not desktop): ?overlay=1 previews the splash's top-left in the browser
            too — the wordmark/traffic-light alignment is exactly what it exists to tune. */}
        {overlay && (
          <div className="titlebar-drag" data-tauri-drag-region>
            <span className="titlebar-brand brand-wordmark">
              <Icon name="logo" size={13} className="mark" /> Delta
            </span>
          </div>
        )}
        {simOverlay && (
          <div className="sim-traffic-lights" aria-hidden="true">
            <span /><span /><span />
          </div>
        )}
        {/* The real Delta mark (6-point star, same as the app/tray icon) — the old
            ✦ text glyph was a 4-point sparkle that read as another product's logo. */}
        <div className="boot-mark">
          <Icon name="logo" size={38} />
        </div>
        <div className="boot-text">
          {/* The splash renders before <I18nProvider>, so it resolves straight from the
              locale dictionaries (same pattern as the `tr` shell helper above). */}
          {hasResumedExisting ? tr("boot.restoring") : tr("boot.starting")}
        </div>
      </div>
    );
  }

  return (
    <I18nProvider locale={locale} onLocaleChange={setLocale}>
      <WorkspaceContext.Provider value={workspace}>
    <div
      className={
        "app" +
        (overlay ? " tauri-overlay" : "") +
        (navCollapsed ? " nav-collapsed" : "") +
        (navCollapsed && isNavPeek ? " nav-peek" : "")
      }
      style={{ "--nav-w": `${navWidth}px`, "--rail-w": railCssWidth } as CSSProperties}
    >
      {(isSidebarOverlay || isRailOverlay) && (
        <div
          className={"shell-scrim" + (isSidebarOverlay ? "" : " rail")}
          data-testid="shell-scrim"
          aria-hidden="true"
          onClick={dismissOverlays}
        />
      )}
      {/* Dev-only fake traffic lights so ?overlay=1 previews the real desktop top-left. */}
      {simOverlay && (
        <div className="sim-traffic-lights" aria-hidden="true">
          <span /><span /><span />
        </div>
      )}
      {/* UX-026: automation-start toast — quiet panel, neutral dot/drain, accent only
          on the action (rev 2); auto-dismisses with the 5s drain bar. */}
      {runToast && (
        <div
          className="fixed top-3 right-3 z-[45] w-[290px] bg-panel border border-line rounded-xl shadow-lg px-3.5 pt-3 pb-2.5"
          data-testid="automation-toast"
        >
          <div className="flex items-center gap-2 text-[12.5px] font-semibold">
            <span className="w-[7px] h-[7px] rounded-full bg-faint toast-pulse" />
            Automation started
          </div>
          <div className="text-[12.5px] text-muted mt-0.5 ml-[15px] truncate">
            {runToast.title} · {runToast.time} run
          </div>
          <div className="flex items-center justify-between ml-[15px] mt-1.5">
            <button
              className="text-[12.5px] text-primary font-medium"
              data-testid="toast-view-run"
              onClick={() => {
                selectSession(runToast.sessionId, runToast.workspace);
                setRunToast(null);
              }}
            >
              View run ›
            </button>
            <button
              className="text-[12px] text-faint px-0.5"
              data-testid="toast-dismiss"
              title={tr("common.dismiss")}
              onClick={() => setRunToast(null)}
            >
              ✕
            </button>
          </div>
          <div className="absolute left-3 right-3 bottom-1 h-[2px] rounded bg-line overflow-hidden">
            <span className="block h-full bg-faint toast-drain" />
          </div>
        </div>
      )}
      {/* When collapsed, a thin left-edge zone peeks the nav back as a floating overlay. */}
      {navCollapsed && (
        <div
          className="nav-hover-zone"
          onMouseEnter={() => setNavPeek(true)}
          aria-hidden="true"
        />
      )}
      {/* Edge tabs: one handle on each side panel's edge, the same spot to close and to reopen. The right tab is the single task-panel entry (§32). */}
      <EdgeTab
        side="left"
        isExpanded={!navCollapsed}
        label={navCollapsed ? tr("common.showSidebar") : tr("common.hideSidebar")}
        onClick={toggleNav}
        onMouseEnter={navCollapsed ? () => setNavPeek(true) : undefined}
        testId="edge-tab-nav"
      />
      {surface === "session" && (
        <EdgeTab
          side="right"
          isExpanded={!isRailHidden}
          label={isRailHidden ? tr("common.showSidePanel") : tr("common.hideSidePanel")}
          onClick={() => setRailHidden((hidden) => !hidden)}
          testId="edge-tab-rail"
        />
      )}
      {isEgressUnchosen && !isOnboarding && <EgressChoice onChosen={() => setEgressUnchosen(false)} />}
      {isOnboarding && (
        <Onboarding
          onDone={(next) => {
            setOnboarding(false);
            getHealth().then((h) => setModel(h.model)).catch(() => {});
            loadSettings(); // pick up a model connected during setup (clears the composer chip)
            if (next === "automations") {
              // "Create your first automation" opens the Automations quickstart.
              setSurface("scheduled");
            } else if (next === "work") {
              // "Start working" opens a fresh session with the rail's
              // Access section expanded. Bump after the session switch settles.
              startNewSession();
              setTimeout(openAccess, 80);
            }
          }}
        />
      )}
      <Sidebar
        sessions={sessions}
        activeSession={sessionId}
        onSelectSession={selectSession}
        onRenameSession={renameConversation}
        onDeleteSession={deleteConversation}
        onArchiveSession={toggleArchived}
        onTogglePin={togglePinned}
        onSetReasoningEffort={setSessionReasoning}
        onCarryToTask={carryToTask}
        onManage={() => openSettings("appearance")}
        onOpenScheduled={() => setSurface("scheduled")}
        onOpenAutomation={(id) => {
          setScheduledOpenId(id);
          setSurface("scheduled");
        }}
        onOpenIntegrations={() => setSurface("integrations")}
        onOpenAudit={() => setSurface("audit")}
        onOpenInbox={() => setSurface("inbox")}
        onOpenStatistics={() => setSurface("statistics")}
        onNewSession={startNewSession}
        conversationActive={surface === "session"}
        scheduledActive={surface === "scheduled"}
        integrationsActive={surface === "integrations"}
        auditActive={surface === "audit"}
        statisticsActive={surface === "statistics"}
        inboxActive={surface === "inbox"}
        collapsed={navCollapsed}
        onPeekLeave={() => setNavPeek(false)}
        onResize={setNavWidth}
        resizeMaxWidth={maxNavWidth}
      />
      {surface === "scheduled" ? (
        <ScheduledView
          onOpenRun={openRunSession}
          onRunNow={runTaskNow}
          initialOpenId={scheduledOpenId}
        />
      ) : surface === "integrations" ? (
        <IntegrationsView />
      ) : surface === "settings" ? (
        <SettingsView
          initialTab={settingsTab}
          onCreateSkill={(description) => {
            // The Skills doorway (SKILLS-SPEC §5.2): creation is a conversation. Fresh
            // session, description in the composer — the user reads and hits send. With
            // no description, the prefill invites them to finish the sentence there.
            startNewSession();
            prefillComposer(
              description
                ? `Build a new skill for me: ${description}`
                : "Build a new skill for me: (describe what the skill should do)",
            );
          }}
        />
      ) : surface === "audit" ? (
        <AuditView onOpenSession={(sid) => selectSession(sid, sessions.find((s) => s.session_id === sid)?.workspace ?? "")} />
      ) : surface === "statistics" ? (
        <StatisticsView workspace={sessions.find((s) => s.session_id === sessionId)?.workspace || undefined} />
      ) : surface === "inbox" ? (
        <InboxView onOpenSession={openInboxSession} onOpenArtifact={openInboxArtifact} />
      ) : (
      <div className={"main" + (surface === "session" && !isRailHidden ? " rail-open" : "")}>
        <MainTopbar
          collapsed={navCollapsed}
          title={activeTitle}
          hasSession={!!activeInfo}
          onNewSession={startNewSession}
          onDragStart={beginWindowDrag}
        />
        <div className={"main-workspace" + (isRailHidden ? " rail-hidden" : "")}>
          <div className="main-chat">
            {/* Automation-run context (owner ask 2026-07-04): a __run__ session looked like any
                other chat with no way back to the runs list. Lives INSIDE the chat column (which
                is padded to clear the absolute glass topbar — rendering above .main-workspace put
                it underneath the topbar; owner-reported CSS bug). */}
            {sessionId.startsWith("__run__") && (
              <div
                className="flex items-center gap-2 px-4 py-2 mb-1 rounded-lg text-[12.5px] border border-line bg-selected/40"
                data-testid="run-banner"
              >
                <Icon name="clock" size={14} className="text-primary shrink-0" />
                <span className="truncate text-muted">
                  Scheduled run
                  {runContext?.title ? (
                    <>
                      {" — "}
                      <span className="text-ink font-medium">{runContext.title}</span>
                    </>
                  ) : null}{" "}
                  · started by an automation
                </span>
                <button
                  className="ml-auto shrink-0 text-primary font-medium hover:underline"
                  onClick={() => {
                    if (runContext) setScheduledOpenId(runContext.id);
                    setSurface("scheduled");
                  }}
                >
                  ← Back to runs
                </button>
              </div>
            )}
            <div className="main-scroll" ref={scrollRef} onScroll={handleScroll}>
              {idle ? (
                <SessionIntro onPick={(text) => prefillComposer(text)} />
              ) : (
                <>
                  <Transcript
                    items={items}
                    onApprove={approve}
                    running={isRunning}
                    liveReasoning={isRunning ? reasoningStream : undefined}
                    onRetry={retry}
                    onSwitchModel={openModelSetup}
                    onSaveAsSkill={() => send(tr("skill.savePrompt"))}
                    onRestoreVersion={restoreVersion}
                    canResume={canResume}
                    onResume={resume}
                    onUndoMemory={(id, previous) => void undoMemorySave(id, previous)}
                    onEditMessage={(index) => void editMessage(index)}
                    onRegenerate={(index, attachments) => void regenerateReply(index, attachments)}
                    onSendToMain={sendToMain}
                    onBranch={(index) => void branchFromAnswer(index)}
                    onUndoFiles={undoFiles}
                    // §33 ref #3: sub-threshold streamed text renders INSIDE the live turn
                    // group (header when collapsed, quiet line when expanded) — never as a
                    // floating paragraph.
                    streamingText={streamMode(streaming, items, isRunning) === "quiet" ? streaming : undefined}
                  />
                  {/* Compaction runs between provider turns (nothing streams during it), so
                      the transient takes over the waiting slot with a specific label. */}
                  {isRunning && isCompacting && (
        <WaitingForAgent label={tr("transcript.compacting")} />
      )}
                  {isRunning &&
                    !isCompacting &&
                    !reasoningStream &&
                    (!streaming || streamMode(streaming, items, isRunning) === "hold") &&
                    !isLastAssistant(items) && (
                      <LiveRunStatus
                        startedAt={turnStartedAt}
                        retry={retryInfo}
                        isAwaitingUser={isAwaitingUser}
                        isStopping={isStopping}
                        step={stepInfo}
                      />
                    )}
                  {streaming && streamMode(streaming, items, isRunning) === "answer" && (
                    <div className="transcript">
                      <div className="bubble-assistant">
                        <Markdown text={streaming} />
                        <span className="stream-cursor">▍</span>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Scrolled up while the transcript is still growing → offer the way back down.
                Zero-height strip keeps the pill floating over the scroll area, above the
                composer, without reserving layout space. */}
            {!isFollowing && (isRunning || !!streaming) && (
              <div className="relative h-0 z-10">
                <button
                  className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2.5 py-1 rounded-full border border-line bg-panel shadow-sm text-[12px] text-muted hover:text-ink cursor-pointer whitespace-nowrap"
                  data-testid="jump-to-latest"
                  onClick={followLatest}
                >
                  <Icon name="chevronDown" size={13} />
                  {tr("transcript.jumpToLatest")}
                </button>
              </div>
            )}

            <TraceLogsPanel traces={artifactTraces[sessionId] ?? []} />

            <Composer
              mode={mode}
              model={model}
              models={models}
              modelLabels={modelLabels}
              running={isRunning}
              connected={isConnected}
              modelReady={isModelReady}
              onConnectModel={openModelSetup}
              onConfigureVoiceInput={() => openSettings("voice")}
              onSend={send}
              onInterrupt={() => void interrupt()}
              isStopping={isStopping}
              onModeChange={changeMode}
              onModelChange={changeModel}
              reasoningEffort={
                reasoningOverrides[sessionId] ||
                sessions.find((session) => session.session_id === sessionId)?.reasoning_effort ||
                "auto"
              }
              onReasoningEffortChange={(effort) => void setSessionReasoning(sessionId, effort)}
              externalNotice={composerNotice}
              onExternalNoticeDismiss={() => setComposerNotice(null)}
              sessionId={sessionId}
              workspace={workspace || ""}
              unattended={isUnattended}
              onUnattendedChange={toggleUnattended}
              prefill={composerPrefill}
              resetKey={sessionId}
              usage={usage}
              contextWindow={modelContextWindows[model]}
              contextBar={hasContextBar}
              uiExtensions={uiExtensionPanels}
              queue={queue}
              onQueue={queueMessage}
              onQueueRemove={removeQueued}
              onQueueInterject={interjectQueued}
              approvalSlot={
                // Live inline cards are for ATTENDED sessions only; when Unattended the prompt is
                // parked in the Inbox and surfaced via the answer-in-context card below.
                !isUnattended && pendingPlan?.kind === "planreq" ? (
                  <PlanCard item={pendingPlan} onRespond={respondPlan} />
                ) : !isUnattended && pendingDirReq?.kind === "dirreq" ? (
                  <DirectoryRequestCard item={pendingDirReq} onRespond={respondDirectory} />
                ) : !isUnattended && pendingApproval?.kind === "approval" && !modalApproval ? (
                  <ApprovalCard item={pendingApproval} onApprove={approve} runTask={runContext} compact />
                ) : !isUnattended && pendingQuestion?.kind === "question" ? (
                  // Live ask_user in an attended session — answer inline (reuses the Inbox card UI).
                  <InboxItemCard
                    item={{
                      id: "live-question",
                      session_id: sessionId,
                      kind: "question",
                      title: pendingQuestion.question,
                      body: "",
                      state: "pending",
                      resolution: null,
                      inbox: "default",
                      created_at: "",
                      resolved_at: null,
                      options: pendingQuestion.options,
                      allow_text: pendingQuestion.allow_text,
                      multi: pendingQuestion.multi,
                      header: pendingQuestion.header,
                      questions: pendingQuestion.questions,
                    }}
                    onResolve={(_id, answer) => answerQuestion(answer)}
                    compact
                  />
                ) : sessionInbox[0] ? (
                  // Unattended session blocked on an Inbox item — answer it in context.
                  <InboxItemCard item={sessionInbox[0]} onResolve={resolveSessionInbox} compact />
                ) : undefined
              }
            />
                  </div>
          <RightRail
            active={surface === "session" && !isRailHidden}
            sessionId={sessionId}
            refreshKey={browserRefreshKey}
            toolNames={turnToolNames(items)}
            todo={todo}
            running={isRunning}
            items={items}
            usage={usage}
            onPreviewChange={onArtifactPreview}
            showArtifacts
            branch={branch}
            scratchPrimary
            openAccessKey={accessKey}
            onOpenIntegrations={() => setSurface("integrations")}
            approvals={[...(approvalLog[sessionId] ?? []), ...items.filter((i) => i.kind === "approval" && !i.resolved)]}
            onResize={(width) => (isArtifactOpen ? setArtifactRailWidth(width) : setRailWidth(width))}
            resizeMaxWidth={maxRailWidth}
          />
        </div>
      </div>
      )}

      {modalApproval && (
        <ApprovalModal key={items.indexOf(modalApproval)} item={modalApproval} onApprove={approve} />
      )}

      {workspaceTrustRequest && (
        <WorkspaceTrustPrompt
          request={workspaceTrustRequest}
          onClose={() => setWorkspaceTrustRequest(null)}
        />
      )}
    </div>
      </WorkspaceContext.Provider>
    </I18nProvider>
  );
}

function isLastAssistant(items: Item[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "notice") continue;
    return item.kind === "assistant";
  }
  return false;
}


