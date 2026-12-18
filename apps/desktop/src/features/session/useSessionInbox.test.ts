import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  announceInboxUnlock,
  getInbox,
  getUnattended,
  resolveInboxItem,
  setUnattended,
} from "../../api";
import { useSessionInbox } from "./useSessionInbox";

vi.mock("../../api", () => ({
  announceInboxUnlock: vi.fn(),
  getInbox: vi.fn(),
  getUnattended: vi.fn(),
  resolveInboxItem: vi.fn(),
  setUnattended: vi.fn(),
}));

const item = { id: "i1", kind: "approval" } as never;

const setup = () => {
  const onResolved = vi.fn();
  const view = renderHook(() =>
    useSessionInbox({
      surface: "session",
      sessionId: "s1",
      browserRefreshKey: 0,
      onResolved,
    }),
  );
  return { onResolved, view };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getInbox).mockResolvedValue([item]);
  vi.mocked(getUnattended).mockResolvedValue(true);
});

describe("useSessionInbox", () => {
  it("loads the active session's items and unattended flag", async () => {
    const { view } = setup();
    await waitFor(() => expect(view.result.current.sessionInbox).toEqual([item]));
    expect(view.result.current.isUnattended).toBe(true);
    expect(view.result.current.unattendedRef.current).toBe(true);
  });

  it("drops a resolved item optimistically", async () => {
    const { view } = setup();
    await waitFor(() => expect(view.result.current.sessionInbox).toEqual([item]));
    act(() => view.result.current.dropSessionInbox("approval"));
    expect(view.result.current.sessionInbox).toEqual([]);
  });

  it("routes unattended mode through the authority and unlocks the inbox", async () => {
    const { view } = setup();
    await act(async () => view.result.current.toggleUnattended(true));
    expect(setUnattended).toHaveBeenCalledWith("s1", true);
    expect(announceInboxUnlock).toHaveBeenCalled();
    expect(view.result.current.isUnattended).toBe(true);
  });

  it("resolves an item, reloads, and reports the change", async () => {
    const { onResolved, view } = setup();
    await waitFor(() => expect(view.result.current.sessionInbox).toEqual([item]));
    await act(async () => view.result.current.resolveSessionInbox("i1", "approved"));
    expect(resolveInboxItem).toHaveBeenCalledWith("i1", "approved");
    expect(onResolved).toHaveBeenCalled();
    expect(getInbox).toHaveBeenCalledTimes(2);
  });
});
