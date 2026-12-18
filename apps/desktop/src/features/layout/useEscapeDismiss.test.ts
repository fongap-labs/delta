import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useEscapeDismiss } from "./useEscapeDismiss";

const pressEscape = () =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });

describe("useEscapeDismiss", () => {
  it("dismisses on Escape while active", () => {
    const onDismiss = vi.fn();
    renderHook(() => useEscapeDismiss(true, onDismiss));
    pressEscape();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does nothing while inactive or for another key", () => {
    const onDismiss = vi.fn();
    const { rerender } = renderHook(
      ({ isActive }: { isActive: boolean }) => useEscapeDismiss(isActive, onDismiss),
      { initialProps: { isActive: false } },
    );
    pressEscape();
    expect(onDismiss).not.toHaveBeenCalled();
    rerender({ isActive: true });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(onDismiss).not.toHaveBeenCalled();
    pressEscape();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
