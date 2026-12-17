import type { Dispatch, RefObject, SetStateAction } from "react";
import { getSessionMessages, type Session } from "../../api";
import { itemsFromMessages } from "../../itemsFromMessages";
import type { Item } from "../../types";

/// Stopping the running answer.
///
/// Shows "Stopping…" at once and never fails silently: if the runtime says
/// nothing was running the view was stale, so it settles from the stored
/// thread; if the request itself failed, the caller says so instead of leaving
/// a button that appears to do nothing.
export function useInterrupt({
  sessionId,
  sessionRef,
  foregroundSessionIdRef,
  stoppedByUserRef,
  isStopping,
  setStopping,
  setRunning,
  setItems,
  onFailed,
}: {
  sessionId: string;
  sessionRef: RefObject<Session | null>;
  foregroundSessionIdRef: RefObject<string>;
  stoppedByUserRef: RefObject<string | null>;
  isStopping: boolean;
  setStopping: Dispatch<SetStateAction<boolean>>;
  setRunning: Dispatch<SetStateAction<boolean>>;
  setItems: Dispatch<SetStateAction<Item[]>>;
  onFailed: () => void;
}) {
  return async () => {
    const session = sessionRef.current;
    const targetSessionId = sessionId;
    if (!session || isStopping) return;
    setStopping(true);
    stoppedByUserRef.current = targetSessionId;
    const result = await session.interrupt();
    if (foregroundSessionIdRef.current !== targetSessionId) return;
    if (!result.ok) {
      setStopping(false);
      onFailed();
    } else if (result.cancelled === false) {
      setStopping(false);
      setRunning(false);
      getSessionMessages(targetSessionId)
        .then((messages) => {
          if (foregroundSessionIdRef.current === targetSessionId) {
            setItems(itemsFromMessages(messages));
          }
        })
        .catch(() => {});
    }
  };
}
