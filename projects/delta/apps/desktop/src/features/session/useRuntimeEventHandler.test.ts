import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Item } from "../../types";
import { useRuntimeEventHandler } from "./useRuntimeEventHandler";

describe("useRuntimeEventHandler", () => {
  it("appends a notice to the transcript", () => {
    const setItems = vi.fn();
    const { result } = renderHook(() =>
      useRuntimeEventHandler(
        () =>
          ({
            foregroundSessionIdRef: { current: "s1" },
            sessionId: "s1",
            setCompacting: vi.fn(),
            setRetryInfo: vi.fn(),
            setStopping: vi.fn(),
            setItems,
          }) as never,
      ),
    );
    act(() => result.current({ type: "notice", payload: { text: "hello" } } as never));
    expect(setItems).toHaveBeenCalled();
    const update = setItems.mock.calls[0][0] as (items: Item[]) => Item[];
    const [item] = update([]);
    expect(item.kind).toBe("notice");
    expect((item as { text?: string }).text).toContain("hello");
  });
});
