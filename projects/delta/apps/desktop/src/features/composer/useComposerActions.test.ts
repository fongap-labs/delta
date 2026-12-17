import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Item } from "../../types";
import { useComposerActions } from "./useComposerActions";

const harness = () => {
  // Stable across renders, like the real refs and callbacks.
  const session = { userMessage: vi.fn() };
  const running = { current: false };
  const stopped = { current: "s1" as string | null };
  const followLatest = vi.fn();
  return () => {
    const [items, setItems] = useState<Item[]>([]);
    const [notice, setNotice] = useState<string | null>("old");
    const actions = useComposerActions({
      model: "m1",
      sessionRef: { current: session } as never,
      isRunningRef: running as never,
      stoppedByUserRef: stopped as never,
      followLatest,
      setItems,
      setComposerNotice: setNotice,
    });
    return { ...actions, items, notice, session, running, stopped, followLatest };
  };
};

describe("useComposerActions", () => {
  it("mirrors the message, clears the stale state and hands it to the session", () => {
    const { result } = renderHook(harness());
    act(() => result.current.send("hello", undefined, "coding"));
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0].kind).toBe("user");
    expect((result.current.items[0] as { text: string }).text).toBe("/coding hello");
    expect(result.current.notice).toBeNull();
    expect(result.current.stopped.current).toBeNull();
    expect(result.current.session.userMessage).toHaveBeenCalledWith(
      "hello",
      undefined,
      "m1",
      "coding",
    );
    expect(result.current.followLatest).toHaveBeenCalled();
  });

  it("marks a message sent during a run as a steer", () => {
    const { result } = renderHook(harness());
    act(() => {
      result.current.running.current = true;
      result.current.send("more");
    });
    expect((result.current.items[0] as { steer?: boolean }).steer).toBe(true);
  });

  it("prefills the composer with a new nonce for repeated text", () => {
    const { result } = renderHook(harness());
    act(() => result.current.prefillComposer("draft"));
    expect(result.current.composerPrefill).toMatchObject({ text: "draft", nonce: 1 });
    act(() => result.current.prefillComposer("draft"));
    expect(result.current.composerPrefill).toMatchObject({ text: "draft", nonce: 2 });
  });
});
