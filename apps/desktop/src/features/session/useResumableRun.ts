import { useEffect, useState, type RefObject } from "react";
import { getResumable, type Session } from "../../api";
import { interruptedAnchor } from "../../components/Transcript";
import type { Item } from "../../types";

/// Whether the interrupted run at the tail can resume.
///
/// Only asked while the transcript ends in an "Interrupted." notice and nothing
/// is running; a failed ask shows no button rather than a wrong one.
export function useResumableRun({
  sessionId,
  isRunning,
  items,
  sessionRef,
  setRunning,
}: {
  sessionId: string;
  isRunning: boolean;
  items: Item[];
  sessionRef: RefObject<Session | null>;
  setRunning: (running: boolean) => void;
}) {
  const [canResume, setCanResume] = useState(false);
  const hasInterruptedTail = interruptedAnchor(items) !== -1;

  useEffect(() => {
    if (!sessionId || isRunning || !hasInterruptedTail) {
      setCanResume(false);
      return;
    }
    let isCurrent = true;
    getResumable(sessionId)
      .then((isResumable) => {
        if (isCurrent) setCanResume(isResumable);
      })
      .catch(() => {
        if (isCurrent) setCanResume(false);
      });
    return () => {
      isCurrent = false;
    };
  }, [sessionId, isRunning, hasInterruptedTail]);

  const resume = () => {
    setCanResume(false);
    setRunning(true); // turn_start confirms; a refused resume still ends in turn_done
    sessionRef.current?.resume();
  };

  return { canResume, resume };
}
