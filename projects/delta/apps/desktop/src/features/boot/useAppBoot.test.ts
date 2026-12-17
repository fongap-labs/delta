import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getEgressSettings,
  getHealth,
  getSessionMessages,
  getSessions,
  getSettings,
} from "../../api";
import { useAppBoot } from "./useAppBoot";

vi.mock("../../api", () => ({
  getEgressSettings: vi.fn(),
  getHealth: vi.fn(),
  getSessionMessages: vi.fn(),
  getSessions: vi.fn(),
  getSettings: vi.fn(),
}));

vi.mock("../../tauri", () => ({ isTauri: () => false }));

const setup = () => {
  const callbacks = {
    activateSession: vi.fn(),
    loadSettings: vi.fn(),
    setSessions: vi.fn(),
    setWorkspace: vi.fn(),
    setBranch: vi.fn(),
    setItems: vi.fn(),
    setUsage: vi.fn(),
    setModel: vi.fn(),
  };
  const view = renderHook(
    ({ connected }: { connected: boolean }) =>
      useAppBoot({ ...callbacks, isConnected: connected }),
    { initialProps: { connected: false } },
  );
  return { callbacks, view };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getHealth).mockResolvedValue({ model: "m1" } as never);
  vi.mocked(getSettings).mockResolvedValue({ onboarded: true } as never);
  vi.mocked(getEgressSettings).mockResolvedValue({ is_chosen: true } as never);
  vi.mocked(getSessionMessages).mockResolvedValue([] as never);
});

describe("useAppBoot", () => {
  it("resumes the most recent task and loads settings", async () => {
    vi.mocked(getSessions).mockResolvedValue([
      { session_id: "old", updated_at: "2026-01-01" },
      { session_id: "new", updated_at: "2026-02-01", workspace: "D:/ws" },
    ] as never);

    const { callbacks, view } = setup();
    await waitFor(() => expect(view.result.current.isBooting).toBe(false));
    expect(callbacks.setModel).toHaveBeenCalledWith("m1");
    expect(callbacks.setWorkspace).toHaveBeenCalledWith("D:/ws");
    expect(callbacks.activateSession).toHaveBeenCalledWith("new");
    expect(callbacks.loadSettings).toHaveBeenCalled();
    expect(view.result.current.hasResumedExisting).toBe(true);
  });

  it("starts fresh when there is no prior task", async () => {
    vi.mocked(getSessions).mockResolvedValue([] as never);
    const { callbacks, view } = setup();
    await waitFor(() => expect(view.result.current.isBooting).toBe(false));
    expect(callbacks.activateSession).not.toHaveBeenCalled();
    expect(view.result.current.hasResumedExisting).toBe(false);
  });

  it("reveals the UI once the restored session connects", async () => {
    vi.mocked(getSessions).mockResolvedValue([] as never);
    const { view } = setup();
    await waitFor(() => expect(view.result.current.isBooting).toBe(false));
    expect(view.result.current.isUiReady).toBe(false);
    act(() => view.rerender({ connected: true }));
    await waitFor(() => expect(view.result.current.isUiReady).toBe(true));
  });
});
