import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SHELL_BREAKPOINTS, shellSizeForWidth, useViewport } from "./viewport";

const setWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });

describe("shell viewport", () => {
  it("maps widths to the documented breakpoints", () => {
    expect(shellSizeForWidth(1280)).toBe("wide");
    expect(shellSizeForWidth(SHELL_BREAKPOINTS.compact + 1)).toBe("wide");
    expect(shellSizeForWidth(SHELL_BREAKPOINTS.compact)).toBe("compact");
    expect(shellSizeForWidth(SHELL_BREAKPOINTS.narrow)).toBe("narrow");
    expect(shellSizeForWidth(SHELL_BREAKPOINTS.phone)).toBe("phone");
    expect(shellSizeForWidth(320)).toBe("phone");
  });

  it("follows window resizes", () => {
    setWidth(1280);
    const { result } = renderHook(() => useViewport());
    expect(result.current.size).toBe("wide");
    act(() => {
      setWidth(700);
      window.dispatchEvent(new Event("resize"));
    });
    expect(result.current.size).toBe("narrow");
    expect(result.current.isNarrow).toBe(true);
    expect(result.current.isPhone).toBe(false);
  });
});
