import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useLiveStream } from "./useLiveStream";

describe("useLiveStream", () => {
  it("keeps the ref mirror in step with the streamed answer", () => {
    const { result } = renderHook(() => useLiveStream());
    act(() => result.current.setStreaming("first"));
    act(() => result.current.setStreaming((current) => current + " second"));
    expect(result.current.streaming).toBe("first second");
    // Event handlers read the ref, not the render-time state.
    expect(result.current.streamingRef.current).toBe("first second");
  });

  it("mirrors the reasoning stream and clears independently", () => {
    const { result } = renderHook(() => useLiveStream());
    act(() => result.current.setReasoningStream("thinking"));
    expect(result.current.reasoningStream).toBe("thinking");
    expect(result.current.reasoningRef.current).toBe("thinking");
    act(() => result.current.setReasoningStream(""));
    expect(result.current.streaming).toBe("");
    expect(result.current.reasoningRef.current).toBe("");
  });
});
