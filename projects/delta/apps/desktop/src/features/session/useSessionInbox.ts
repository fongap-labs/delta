import { useCallback, useEffect, useRef, useState } from "react";
import {
  announceInboxUnlock,
  getInbox,
  getUnattended,
  resolveInboxItem,
  setUnattended,
  type InboxItem,
} from "../../api";

/// The active session's pending Inbox items and Unattended flag.
///
/// Loads on session change, after each turn and on a slow poll, so an
/// unattended agent's new question surfaces without a manual refresh. The flag
/// is mirrored in a ref because the WebSocket handler closes over stale state.
export function useSessionInbox({
  surface,
  sessionId,
  browserRefreshKey,
  onResolved,
}: {
  surface: string;
  sessionId: string;
  browserRefreshKey: number;
  onResolved: () => void;
}) {
  const [sessionInbox, setSessionInbox] = useState<InboxItem[]>([]);
  const [isUnattended, setUnattendedState] = useState(false);
  const unattendedRef = useRef(false);

  const markUnattended = useCallback((isOn: boolean) => {
    unattendedRef.current = isOn;
    setUnattendedState(isOn);
  }, []);

  useEffect(() => {
    if (surface !== "session") return;
    const load = () => {
      getInbox(sessionId, "pending").then(setSessionInbox).catch(() => setSessionInbox([]));
      getUnattended(sessionId).then(markUnattended).catch(() => markUnattended(false));
    };
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [surface, sessionId, browserRefreshKey, markUnattended]);

  const toggleUnattended = async (isOn: boolean) => {
    await setUnattended(sessionId, isOn);
    markUnattended(isOn);
    // Unlock the Inbox indicator when unattended mode is enabled.
    if (isOn) announceInboxUnlock();
  };

  const resolveSessionInbox = async (id: string, resolution: string) => {
    await resolveInboxItem(id, resolution);
    getInbox(sessionId, "pending").then(setSessionInbox).catch(() => setSessionInbox([]));
    onResolved(); // the attention badge should drop right away
  };

  // Resolving a live prompt also resolves its parked Inbox mirror server-side, but the
  // polled copy stays "pending" for up to a cycle. Drop it optimistically; the poll
  // restores anything genuinely still pending.
  const dropSessionInbox = (kind: string) =>
    setSessionInbox((current) => current.filter((item) => item.kind !== kind));

  return {
    sessionInbox,
    isUnattended,
    unattendedRef,
    markUnattended,
    toggleUnattended,
    resolveSessionInbox,
    dropSessionInbox,
  };
}
