import { useState, type RefObject } from "react";
import { parseArtifactUpdate, upsertArtifactTrace, type ArtifactTrace } from "../../artifactTrace";
import type { CompletionFile } from "../../completionNotice";

/// Artifact traces per session plus the refresh counter the right rail follows.
///
/// `artifact_updated` events feed the traces; anything that may have changed the
/// rail's data (a file write, an undo, a browser action) bumps the counter.
export function useArtifactSurface({
  sessionId,
  turnFilesRef,
}: {
  sessionId: string;
  turnFilesRef: RefObject<CompletionFile[]>;
}) {
  const [artifactTraces, setArtifactTraces] = useState<Record<string, ArtifactTrace[]>>({});
  const [browserRefreshKey, setBrowserRefreshKey] = useState(0);

  const refreshArtifacts = () => setBrowserRefreshKey((key) => key + 1);

  const recordArtifactUpdate = (update: Record<string, unknown>) => {
    const trace = parseArtifactUpdate(update);
    if (trace && trace.status !== "drafting") {
      turnFilesRef.current = [
        ...turnFilesRef.current.filter((file) => file.path !== trace.path),
        { path: trace.path, name: trace.name },
      ];
    }
    if (trace) {
      setArtifactTraces((previous) => ({
        ...previous,
        [sessionId]: upsertArtifactTrace(previous[sessionId] ?? [], trace),
      }));
    }
  };

  return { artifactTraces, browserRefreshKey, recordArtifactUpdate, refreshArtifacts };
}
