import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OPEN_ARTIFACT_EVENT } from "../../components/Markdown";
import { useInboxNavigation } from "./useInboxNavigation";

const setup = () => {
  const selectSession = vi.fn().mockResolvedValue(undefined);
  const setRailHidden = vi.fn();
  const view = renderHook(
    ({ surface, sessionId, railHidden }: { surface: string; sessionId: string; railHidden: boolean }) =>
      useInboxNavigation({
        surface,
        sessionId,
        isRailHidden: railHidden,
        selectSession,
        setRailHidden,
      }),
    { initialProps: { surface: "inbox", sessionId: "s0", railHidden: false } },
  );
  return { selectSession, setRailHidden, view };
};

describe("useInboxNavigation", () => {
  it("opens the inbox session directly", () => {
    const { selectSession, view } = setup();
    view.result.current.openInboxSession("s1", "D:/ws");
    expect(selectSession).toHaveBeenCalledWith("s1", "D:/ws");
  });

  it("opens the run's session first, then shows the file once it is on screen", async () => {
    const { selectSession, setRailHidden, view } = setup();
    const seen: string[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent).detail.path);
    window.addEventListener(OPEN_ARTIFACT_EVENT, listener);

    act(() => view.result.current.openInboxArtifact("s2", "D:/ws", "out/a.md"));
    expect(setRailHidden).toHaveBeenCalledWith(false);
    expect(selectSession).toHaveBeenCalledWith("s2", "D:/ws");
    // The pending file waits for the matching session to be on screen.
    expect(seen).toEqual([]);

    act(() => view.rerender({ surface: "session", sessionId: "s2", railHidden: false }));
    await waitFor(() => expect(seen).toEqual(["out/a.md"]));
    window.removeEventListener(OPEN_ARTIFACT_EVENT, listener);
  });

  it("holds the file while the rail is hidden", async () => {
    const { view } = setup();
    const seen: string[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent).detail.path);
    window.addEventListener(OPEN_ARTIFACT_EVENT, listener);

    act(() => view.result.current.openInboxArtifact("s2", "", "out/a.md"));
    act(() => view.rerender({ surface: "session", sessionId: "s2", railHidden: true }));
    await new Promise((done) => setTimeout(done, 10));
    expect(seen).toEqual([]);
    window.removeEventListener(OPEN_ARTIFACT_EVENT, listener);
  });
});
