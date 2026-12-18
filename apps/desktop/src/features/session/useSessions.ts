import { useCallback, useEffect, useState } from "react";
import { getSessions, renameSession, setReasoningEffort, setSessionFlags } from "../../api";
import type { SessionInfo } from "../../types";

/// The task list, its poll and the per-session mutations that keep it current.
export function useSessions() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [reasoningOverrides, setReasoningOverrides] = useState<Record<string, string>>({});

  // Fetch every Delta task so the sidebar stays in sync with the native store.
  const refreshSessions = useCallback(() => {
    // A sidecar restart or a transient local request failure must not make every background
    // conversation vanish from the sidebar. Keep the last good snapshot until a fresh one lands.
    getSessions().then(setSessions).catch(() => {});
  }, []);

  useEffect(() => {
    refreshSessions();
  }, [refreshSessions]);

  // Poll the session list so the attention/liveness badges stay live and sessions created
  // out-of-band (unattended work, messaging, automations) appear without a manual refresh.
  useEffect(() => {
    const timer = setInterval(refreshSessions, 5000);
    return () => clearInterval(timer);
  }, [refreshSessions]);

  const renameConversation = async (id: string, title: string) => {
    const result = await renameSession(id, title);
    if (result.ok) refreshSessions();
  };
  const togglePinned = async (id: string, isPinned: boolean) => {
    await setSessionFlags(id, { pinned: isPinned });
    refreshSessions();
  };
  const setSessionReasoning = async (id: string, effort: string) => {
    const result = await setReasoningEffort(id, effort);
    if (!result.ok) return;
    const saved = result.reasoning_effort || effort;
    setReasoningOverrides((current) => ({ ...current, [id]: saved }));
    // PATCH is authoritative for the current source tree. Reflect it immediately instead
    // of waiting for the poll; the later refresh verifies persistence from the server.
    setSessions((current) => {
      if (!current.some((session) => session.session_id === id)) return current;
      return current.map((session) =>
        session.session_id === id ? { ...session, reasoning_effort: saved } : session,
      );
    });
    void refreshSessions();
  };

  return {
    sessions,
    setSessions,
    refreshSessions,
    reasoningOverrides,
    renameConversation,
    togglePinned,
    setSessionReasoning,
  };
}
