import { describe, expect, it } from "vitest";
import {
  resolveDirRequest,
  resolveLastApproval,
  resolveLastPlan,
  resolveLastQuestion,
} from "./pendingRequests";
import type { Item } from "./types";

const approval = (name: string, resolved?: "once"): Item =>
  resolved ? { kind: "approval", name, args: {}, reason: "", resolved } : { kind: "approval", name, args: {}, reason: "" };

describe("pending request resolution", () => {
  it("resolves only the last open approval and leaves earlier ones open", () => {
    const items = [approval("first"), approval("second")];
    const next = resolveLastApproval(items, "once");
    expect(next[0]).toMatchObject({ kind: "approval" });
    expect((next[0] as { resolved?: unknown }).resolved).toBeUndefined();
    expect(next[1]).toMatchObject({ kind: "approval", resolved: "once" });
    // Pure: the input is not mutated.
    expect((items[1] as { resolved?: unknown }).resolved).toBeUndefined();
  });

  it("skips approvals that are already resolved", () => {
    const items = [approval("open"), approval("done", "once")];
    const next = resolveLastApproval(items, "deny");
    expect(next[0]).toMatchObject({ resolved: "deny" });
    expect(next[1]).toMatchObject({ resolved: "once" });
  });

  it("resolves the last directory request", () => {
    const items: Item[] = [
      { kind: "dirreq", reason: "read a folder" },
      { kind: "dirreq", reason: "write a folder", writable: true },
    ];
    const next = resolveDirRequest(items, "granted");
    expect((next[0] as { resolved?: unknown }).resolved).toBeUndefined();
    expect(next[1]).toMatchObject({ resolved: "granted" });
  });

  it("resolves the last plan and the last question independently", () => {
    const plan = resolveLastPlan([{ kind: "planreq", plan: "do it" }], "approved");
    expect(plan[0]).toMatchObject({ kind: "planreq", resolved: "approved" });
    const question = resolveLastQuestion(
      [{ kind: "question", question: "which?" }, { kind: "question", question: "again?" }],
      "the answer",
    );
    expect((question[0] as { resolved?: unknown }).resolved).toBeUndefined();
    expect(question[1]).toMatchObject({ resolved: "the answer" });
  });

  it("leaves items of other kinds untouched", () => {
    const items: Item[] = [{ kind: "notice", tone: "info", text: "hello" }];
    expect(resolveLastApproval(items, "once")).toEqual(items);
  });
});
