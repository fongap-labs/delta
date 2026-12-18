import { useCallback, useRef, useState } from "react";
import { getRuntimeState, getSessionMessages } from "../../api";
import { emptyUsage, usageFromMessages } from "../../usage";
import { itemsFromMessages } from "../../itemsFromMessages";
import type { Item, SessionUsage, TodoItem } from "../../types";

/// Which conversation is in front, and switching to another one.
///
/// WebSocket handlers and transcript reads can outlive the visible conversation,
/// so the foreground id is mirrored in a ref: a late response from an old socket
/// must not overwrite the newly selected transcript or its running state.
export function useSessionIdentity({
  newId,
  workspace,
  showSession,
  setTodo,
  setStreaming,
  setRunning,
  setWorkspace,
  setBranch,
  setItems,
  setUsage,
}: {
  newId: () => string;
  workspace: string | null;
  showSession: () => void;
  setTodo: (todo: TodoItem[]) => void;
  setStreaming: (value: string) => void;
  setRunning: (running: boolean) => void;
  setWorkspace: (workspace: string | null) => void;
  setBranch: (branch: string | null) => void;
  setItems: (items: Item[]) => void;
  setUsage: (usage: SessionUsage) => void;
}) {
  const [sessionId, setSessionId] = useState<string>(newId);
  const foregroundSessionIdRef = useRef(sessionId);

  const activateSession = useCallback((id: string) => {
    foregroundSessionIdRef.current = id;
    setSessionId(id);
  }, []);

  const selectSession = async (id: string, ws: string) => {
    showSession(); // selecting a conversation always returns to the conversation view
    setTodo([]);
    setStreaming("");
    setRunning(false);
    // A turn keeps running while the user is elsewhere. Ask the runtime up front so the
    // composer shows Stop the instant the view lands; onOpen and the poll correct it.
    getRuntimeState(id)
      .then(({ active }) => {
        if (foregroundSessionIdRef.current === id && active) setRunning(true);
      })
      .catch(() => {});
    if (ws && ws !== workspace) {
      setWorkspace(ws); // switch project to the session's folder
      setBranch(null);
    } else if (!ws) {
      setWorkspace(null);
      setBranch(null);
    }
    activateSession(id);
    try {
      const messages = await getSessionMessages(id);
      if (foregroundSessionIdRef.current !== id) return;
      setItems(itemsFromMessages(messages));
      setUsage(usageFromMessages(messages));
    } catch {
      if (foregroundSessionIdRef.current !== id) return;
      setItems([]);
      setUsage(emptyUsage());
    }
  };

  return { sessionId, activateSession, foregroundSessionIdRef, selectSession };
}
