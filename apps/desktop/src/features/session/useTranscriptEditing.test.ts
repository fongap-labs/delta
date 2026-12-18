import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  branchSession,
  getSessionMessages,
  restoreFileVersion,
  revertSession,
  undoRunFiles,
} from "../../api";
import type { Item } from "../../types";
import { useTranscriptEditing } from "./useTranscriptEditing";

vi.mock("../../api", () => ({
  branchSession: vi.fn(),
  getSessionMessages: vi.fn(),
  restoreFileVersion: vi.fn(),
  revertSession: vi.fn(),
  undoRunFiles: vi.fn(),
}));

const harness = () => {
  // Stable across renders, like the real refs and callbacks.
  const running = { current: false };
  const foreground = { current: "s1" };
  const interrupt = vi.fn().mockResolvedValue(undefined);
  const prefillComposer = vi.fn();
  const send = vi.fn();
  const refreshSessions = vi.fn();
  const selectSession = vi.fn().mockResolvedValue(undefined);
  const refreshArtifacts = vi.fn();
  const tr = (key: string, vars?: Record<string, string | number>) =>
    vars?.error ? `${key}:${vars.error}` : key;
  return () => {
    const [items, setItems] = useState<Item[]>([]);
    const actions = useTranscriptEditing({
      sessionId: "s1",
      isRunning: false,
      isRunningRef: running as never,
      foregroundSessionIdRef: foreground as never,
      interrupt,
      prefillComposer,
      setItems,
      send,
      sessions: [],
      tr: tr as never,
      refreshSessions,
      selectSession,
      refreshArtifacts,
    });
    return {
      ...actions,
      items,
      foreground,
      prefillComposer,
      send,
      selectSession,
      refreshArtifacts,
    };
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSessionMessages).mockResolvedValue([] as never);
});

describe("useTranscriptEditing", () => {
  it("reverts, prefills the original text and reloads the thread", async () => {
    vi.mocked(revertSession).mockResolvedValue({ ok: true, text: "original" } as never);
    const { result } = renderHook(harness());
    await act(async () => result.current.editMessage(2));
    expect(revertSession).toHaveBeenCalledWith("s1", 2);
    expect(result.current.prefillComposer).toHaveBeenCalledWith("original");
    expect(getSessionMessages).toHaveBeenCalledWith("s1");
  });

  it("ignores a revert that lands after the user switched sessions", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(revertSession).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }) as never,
    );
    const { result } = renderHook(harness());
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.editMessage(1);
    });
    act(() => {
      result.current.foreground.current = "s2";
    });
    await act(async () => {
      resolve({ ok: true, text: "original" });
      await pending;
    });
    expect(result.current.prefillComposer).not.toHaveBeenCalled();
  });

  it("regenerates by sending the reverted text again", async () => {
    vi.mocked(revertSession).mockResolvedValue({ ok: true, text: "again" } as never);
    const { result } = renderHook(harness());
    await act(async () => result.current.regenerateReply(3));
    expect(result.current.send).toHaveBeenCalledWith("again", undefined);
  });

  it("shows a notice when branching fails and does not navigate", async () => {
    vi.mocked(branchSession).mockResolvedValue({ ok: false, error: "nope" } as never);
    const { result } = renderHook(harness());
    await act(async () => result.current.branchFromAnswer(1));
    expect(result.current.items[0].kind).toBe("notice");
    expect(result.current.selectSession).not.toHaveBeenCalled();
  });

  it("refreshes the artifact list after a file undo or restore", async () => {
    vi.mocked(undoRunFiles).mockResolvedValue({ ok: true } as never);
    vi.mocked(restoreFileVersion).mockResolvedValue({ ok: true } as never);
    const { result } = renderHook(harness());
    await act(async () => result.current.undoFiles("run-1"));
    await act(async () => result.current.restoreVersion("backup", "target"));
    expect(result.current.refreshArtifacts).toHaveBeenCalledTimes(2);
  });
});
