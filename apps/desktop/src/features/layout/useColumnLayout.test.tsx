import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useColumnLayout } from "./useColumnLayout";

const setWidth = (width: number) => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
};

describe("column layout", () => {
  afterEach(() => {
    // Unmount first: the hook listens to resize, and a dispatch after teardown
    // leaves React work running once jsdom is gone ("window is not defined").
    cleanup();
    localStorage.clear();
    setWidth(1024);
  });

  it("collapses the nav on a narrow shell without persisting it", () => {
    setWidth(1280);
    const { result } = renderHook(() => useColumnLayout());
    expect(result.current.navCollapsed).toBe(false);

    act(() => setWidth(800));
    expect(result.current.navCollapsed).toBe(true);
    expect(localStorage.getItem("delta:nav-collapsed:v1")).toBeNull();

    act(() => setWidth(1280));
    expect(result.current.navCollapsed).toBe(false);
  });

  it("keeps a user's explicit collapse when the shell widens", () => {
    setWidth(1280);
    const { result } = renderHook(() => useColumnLayout());
    act(() => result.current.toggleNav());
    expect(result.current.navCollapsed).toBe(true);
    act(() => setWidth(800));
    act(() => setWidth(1280));
    expect(result.current.navCollapsed).toBe(true);
  });

  it("closes the nav transiently without persisting it", () => {
    setWidth(1280);
    const { result } = renderHook(() => useColumnLayout());
    act(() => result.current.closeNav());
    expect(result.current.navCollapsed).toBe(true);
    expect(localStorage.getItem("delta:nav-collapsed:v1")).toBeNull();
  });
});
