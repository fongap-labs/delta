import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSessions, renameSession, setReasoningEffort, setSessionFlags } from "../../api";
import { useSessions } from "./useSessions";

vi.mock("../../api", () => ({
  getSessions: vi.fn(),
  renameSession: vi.fn(),
  setReasoningEffort: vi.fn(),
  setSessionFlags: vi.fn(),
}));

const session = {
  session_id: "s1",
  title: "one",
  reasoning_effort: "auto",
} as unknown as import("../../types").SessionInfo;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSessions).mockResolvedValue([session]);
  vi.mocked(renameSession).mockResolvedValue({ ok: true } as never);
  vi.mocked(setSessionFlags).mockResolvedValue(undefined as never);
  vi.mocked(setReasoningEffort).mockResolvedValue({ ok: true, reasoning_effort: "high" } as never);
});

describe("useSessions", () => {
  it("loads the task list on mount", async () => {
    const { result } = renderHook(() => useSessions());
    await waitFor(() => expect(result.current.sessions).toEqual([session]));
    expect(getSessions).toHaveBeenCalled();
  });

  it("renames and pins through the authority, then refreshes", async () => {
    const { result } = renderHook(() => useSessions());
    await waitFor(() => expect(result.current.sessions).toEqual([session]));
    const calls = vi.mocked(getSessions).mock.calls.length;

    await act(async () => result.current.renameConversation("s1", "renamed"));
    expect(renameSession).toHaveBeenCalledWith("s1", "renamed");
    await act(async () => result.current.togglePinned("s1", true));
    expect(setSessionFlags).toHaveBeenCalledWith("s1", { pinned: true });
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(calls);
  });

  it("reflects a saved reasoning effort immediately", async () => {
    const { result } = renderHook(() => useSessions());
    await waitFor(() => expect(result.current.sessions).toEqual([session]));
    // The poll that follows the PATCH sees the persisted value.
    vi.mocked(getSessions).mockResolvedValue([{ ...session, reasoning_effort: "high" }]);
    await act(async () => result.current.setSessionReasoning("s1", "high"));
    expect(result.current.reasoningOverrides).toEqual({ s1: "high" });
    await waitFor(() => expect(result.current.sessions[0].reasoning_effort).toBe("high"));
  });

  it("keeps the old list when a refresh fails", async () => {
    const { result } = renderHook(() => useSessions());
    await waitFor(() => expect(result.current.sessions).toEqual([session]));
    vi.mocked(getSessions).mockRejectedValue(new Error("offline"));
    await act(async () => {
      await result.current.refreshSessions();
    });
    expect(result.current.sessions).toEqual([session]);
  });
});
