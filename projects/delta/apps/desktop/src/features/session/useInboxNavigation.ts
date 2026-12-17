import { useEffect, useState } from "react";
import { OPEN_ARTIFACT_EVENT } from "../../components/Markdown";

/// Inbox → conversation navigation, including the run-file deep link.
///
/// A finished automation's notice links to a file: the run's session opens
/// first, then the file is shown once that session is on screen and the rail
/// is visible.
export function useInboxNavigation({
  surface,
  sessionId,
  isRailHidden,
  selectSession,
  setRailHidden,
}: {
  surface: string;
  sessionId: string;
  isRailHidden: boolean;
  selectSession: (id: string, workspace: string) => Promise<void>;
  setRailHidden: (hidden: boolean) => void;
}) {
  const [pendingArtifact, setPendingArtifact] = useState<{
    sessionId: string;
    path: string;
  } | null>(null);

  const openInboxSession = (sid: string, workspace: string) => selectSession(sid, workspace);

  const openInboxArtifact = (sid: string, workspace: string, path: string) => {
    setPendingArtifact({ sessionId: sid, path });
    setRailHidden(false);
    void selectSession(sid, workspace);
  };

  useEffect(() => {
    if (
      !pendingArtifact ||
      surface !== "session" ||
      sessionId !== pendingArtifact.sessionId ||
      isRailHidden
    ) {
      return;
    }
    const timer = setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path: pendingArtifact.path } }),
      );
      setPendingArtifact(null);
    }, 0);
    return () => clearTimeout(timer);
  }, [pendingArtifact, surface, sessionId, isRailHidden]);

  return { openInboxSession, openInboxArtifact };
}
