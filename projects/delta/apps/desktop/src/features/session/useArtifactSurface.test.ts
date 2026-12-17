import { act, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import type { CompletionFile } from "../../completionNotice";
import { useArtifactSurface } from "./useArtifactSurface";

const useSurface = () => {
  const turnFilesRef = useRef<CompletionFile[]>([]);
  const surface = useArtifactSurface({ sessionId: "s1", turnFilesRef });
  return { ...surface, turnFilesRef };
};

const frame = (status: string) => ({
  tool_call_id: "call-1",
  artifact: { path: "out/report.md", name: "report.md", status },
});

describe("useArtifactSurface", () => {
  it("records a finalized trace and lists it for the turn", () => {
    const { result } = renderHook(useSurface);
    act(() => result.current.recordArtifactUpdate(frame("finalized")));
    expect(result.current.artifactTraces.s1).toHaveLength(1);
    expect(result.current.artifactTraces.s1[0].path).toBe("out/report.md");
    expect(result.current.turnFilesRef.current).toEqual([
      { path: "out/report.md", name: "report.md" },
    ]);
  });

  it("keeps a drafting trace out of the turn files", () => {
    const { result } = renderHook(useSurface);
    act(() => result.current.recordArtifactUpdate(frame("drafting")));
    expect(result.current.artifactTraces.s1).toHaveLength(1);
    expect(result.current.turnFilesRef.current).toEqual([]);
  });

  it("bumps the refresh key the rail follows", () => {
    const { result } = renderHook(useSurface);
    expect(result.current.browserRefreshKey).toBe(0);
    act(() => result.current.refreshArtifacts());
    expect(result.current.browserRefreshKey).toBe(1);
  });
});
