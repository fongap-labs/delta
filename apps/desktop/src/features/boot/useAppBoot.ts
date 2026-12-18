import { useEffect, useState } from "react";
import {
  getEgressSettings,
  getHealth,
  getSessionMessages,
  getSessions,
  getSettings,
} from "../../api";
import { isTauri } from "../../tauri";
import { emptyUsage, usageFromMessages } from "../../usage";
import { itemsFromMessages } from "../../itemsFromMessages";
import type { Item, SessionInfo, SessionUsage } from "../../types";

/// Startup: wait for the runtime, reopen the most recent task, then reveal the
/// UI once the restored session is connected (or after a short safety net).
export function useAppBoot({
  activateSession,
  loadSettings,
  isConnected,
  setSessions,
  setWorkspace,
  setBranch,
  setItems,
  setUsage,
  setModel,
}: {
  activateSession: (id: string) => void;
  loadSettings: () => void;
  isConnected: boolean;
  setSessions: (sessions: SessionInfo[]) => void;
  setWorkspace: (workspace: string | null) => void;
  setBranch: (branch: string | null) => void;
  setItems: (items: Item[]) => void;
  setUsage: (usage: SessionUsage) => void;
  setModel: (model: string) => void;
}) {
  const [isBooting, setBooting] = useState(true);
  const [isOnboarding, setOnboarding] = useState(false);
  // ADR-0057: until a default egress level is chosen the runtime sends nothing to a
  // model, so the choice is asked on first run and once after the upgrade that
  // introduced it.
  const [isEgressUnchosen, setEgressUnchosen] = useState(false);
  // True once a prior conversation was resumed on boot (drives the splash wording).
  const [hasResumedExisting, setResumedExisting] = useState(false);
  // Latched: keep the splash up until the restored session is CONNECTED.
  const [isUiReady, setUiReady] = useState(false);

  // On boot, reopen the most recent Delta task and preserve its transcript/workspace.
  const resumeLast = async () => {
    let loadedSessions: SessionInfo[] = [];
    try {
      loadedSessions = (await getSessions()).filter(
        (session) => session.session_id && !session.session_id.startsWith("__"),
      );
      setSessions(loadedSessions);
      const ts = (session: SessionInfo) =>
        Date.parse(session.updated_at || "") || Number(session.updated_at) || 0;
      const last = [...loadedSessions].sort((left, right) => ts(right) - ts(left))[0];
      if (!last) return;
      setResumedExisting(true);
      if (last.workspace) {
        setWorkspace(last.workspace);
        setBranch(null);
      }
      try {
        const messages = await getSessionMessages(last.session_id);
        setItems(itemsFromMessages(messages));
        setUsage(usageFromMessages(messages));
      } catch {
        setItems([]);
        setUsage(emptyUsage());
      }
      activateSession(last.session_id);
    } catch {
      /* fall through to the gate */
    }
  };

  useEffect(() => {
    let cancelled = false;
    const attempt = (tries: number) => {
      getHealth()
        .then(async (health) => {
          if (cancelled) return;
          setModel(health.model);
          // First-run setup wizard (desktop): show until the user completes/dismisses it.
          if (isTauri()) {
            getSettings()
              .then((settings) => !cancelled && !settings.onboarded && setOnboarding(true))
              .catch(() => {});
            getEgressSettings()
              .then((egress) => !cancelled && !egress.is_chosen && setEgressUnchosen(true))
              .catch(() => {});
          }
          // Settle the active session BEFORE clearing `booting` (which unblocks the
          // connection effect): an early connect would provision a scratch dir for
          // the throwaway initial session.
          await resumeLast();
          // Re-read settings after runtime health responds to recover from cold-start races.
          loadSettings();
          if (!cancelled) setBooting(false);
        })
        .catch(() => {
          if (cancelled) return;
          if (tries <= 0) {
            setBooting(false);
          } else {
            setTimeout(() => attempt(tries - 1), 500);
          }
        });
    };
    attempt(40); // ~20s of 500ms retries
    return () => {
      cancelled = true;
    };
    // Boot runs once; the callbacks are functions of the first render by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reveal the UI once boot has settled and the restored task is connected.
  useEffect(() => {
    if (isUiReady || isBooting) return;
    if (isConnected) setUiReady(true);
  }, [isUiReady, isBooting, isConnected]);

  // Safety net: a restored session that never reports connected (backend slow or
  // unreachable) must not hold the splash forever.
  useEffect(() => {
    if (isUiReady || isBooting) return;
    const timer = setTimeout(() => setUiReady(true), 1500);
    return () => clearTimeout(timer);
  }, [isUiReady, isBooting]);

  return {
    isBooting,
    isOnboarding,
    setOnboarding,
    isEgressUnchosen,
    setEgressUnchosen,
    hasResumedExisting,
    isUiReady,
  };
}
