import { useEffect, type RefObject } from "react";
import { getRuntimeState } from "../../api";

/// Self-heal the foreground liveness: a turn that finished while its events
/// were in flight (or one resumed from a cold start) leaves `isRunning` lying.
/// Ask the runtime - it is the authority - instead of trusting the last frame.
export function useForegroundLiveness({
  isRunning,
  foregroundSessionIdRef,
  setRunning,
}: {
  isRunning: boolean;
  foregroundSessionIdRef: RefObject<string>;
  setRunning: (running: boolean) => void;
}) {
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => {
      const id = foregroundSessionIdRef.current;
      if (!id) return;
      getRuntimeState(id)
        .then(({ active }) => {
          // A late answer must not settle a session the user already left.
          if (foregroundSessionIdRef.current === id && !active) setRunning(false);
        })
        .catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [isRunning, foregroundSessionIdRef, setRunning]);
}
