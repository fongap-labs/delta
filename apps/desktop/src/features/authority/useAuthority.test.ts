import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAuthority } from "./useAuthority";

describe("useAuthority", () => {
  it("loads, surfaces a failure, and refreshes after an action", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce([1])
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue([2]);
    const { result } = renderHook(() => useAuthority(load));
    await waitFor(() => expect(result.current.rows).toEqual([1]));

    await act(() => result.current.refresh());
    expect(result.current.error).toBe("boom");
    // The last good rows survive a failed read.
    expect(result.current.rows).toEqual([1]);

    const action = vi.fn().mockResolvedValue(undefined);
    await act(() => result.current.act(action));
    expect(action).toHaveBeenCalledTimes(1);
    expect(result.current.rows).toEqual([2]);
    expect(result.current.error).toBeNull();
  });

  it("keeps the error of a failed action", async () => {
    const load = vi.fn().mockResolvedValue([]);
    const { result } = renderHook(() => useAuthority(load));
    await waitFor(() => expect(load).toHaveBeenCalled());
    const action = vi.fn().mockRejectedValue(new Error("denied"));
    await act(() => result.current.act(action));
    expect(result.current.error).toBe("denied");
  });
});
