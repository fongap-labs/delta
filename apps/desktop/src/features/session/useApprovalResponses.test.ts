import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../api";
import type { Item } from "../../types";
import { useApprovalResponses } from "./useApprovalResponses";

const item = (value: Record<string, unknown>) => value as unknown as Item;
const resolved = (value: Item) => (value as { resolved?: unknown }).resolved;

const harness = (initial: Item[]) => {
  // Stable across renders, like the real ref's target and the real callbacks.
  const dropSessionInbox = vi.fn();
  const session = {
    approve: vi.fn(),
    respondPlan: vi.fn(),
    respondDirectory: vi.fn(),
    respondQuestion: vi.fn(),
  };
  return () => {
    const [items, setItems] = useState<Item[]>(initial);
    const [approvalLog, setApprovalLog] = useState<Record<string, Item[]>>({});
    const [mode, setMode] = useState("interactive");
    const sessionRef = useRef<Session | null>(session as unknown as Session);
    const actions = useApprovalResponses({
      items,
      sessionId: "s1",
      sessionRef,
      setItems,
      setApprovalLog,
      dropSessionInbox,
      setMode,
    });
    return { ...actions, items, approvalLog, mode, dropSessionInbox, session };
  };
};

describe("useApprovalResponses", () => {
  it("resolves an approval locally, logs it and tells the session", () => {
    const { result } = renderHook(
      harness([item({ kind: "approval", id: "a1", title: "Write?" })]),
    );
    act(() => result.current.approve("once"));
    expect(resolved(result.current.items[0])).toBe("once");
    expect(result.current.approvalLog.s1).toHaveLength(1);
    expect(result.current.dropSessionInbox).toHaveBeenCalledWith("approval");
    expect(result.current.session.approve).toHaveBeenCalledWith("once");
  });

  it("answers a plan and adopts its mode", () => {
    const { result } = renderHook(harness([item({ kind: "planreq", id: "p1" })]));
    act(() => result.current.respondPlan(true, "auto"));
    expect(resolved(result.current.items[0])).toBe("approved");
    expect(result.current.session.respondPlan).toHaveBeenCalledWith(true, "auto", undefined);
    expect(result.current.mode).toBe("auto");
  });

  it("grants a directory and answers a question", () => {
    const { result } = renderHook(
      harness([item({ kind: "dirreq", id: "d1" }), item({ kind: "question", id: "q1" })]),
    );
    act(() => result.current.respondDirectory(true, "D:/ws", true));
    expect(result.current.session.respondDirectory).toHaveBeenCalledWith(true, "D:/ws", true);
    act(() => result.current.answerQuestion("yes"));
    expect(result.current.session.respondQuestion).toHaveBeenCalledWith("yes");
    expect(result.current.items.every((entry) => resolved(entry))).toBe(true);
  });
});
