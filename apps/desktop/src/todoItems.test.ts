import { describe, expect, it } from "vitest";
import { normalizeTodos } from "./todoItems";

describe("todo normalization", () => {
  it("keeps well-formed items", () => {
    expect(normalizeTodos([{ content: "write tests", status: "in_progress" }])).toEqual([
      { content: "write tests", status: "in_progress" },
    ]);
  });

  it("maps the model's completed alias to done", () => {
    expect(normalizeTodos([{ content: "ship", status: "completed" }])).toEqual([
      { content: "ship", status: "done" },
    ]);
  });

  it("turns bare strings into pending items", () => {
    expect(normalizeTodos(["first", "second"])).toEqual([
      { content: "first", status: "pending" },
      { content: "second", status: "pending" },
    ]);
  });

  it("falls back to pending for an unknown status and missing content", () => {
    expect(normalizeTodos([{ status: "blocked" }, { content: "ok", status: "done" }])).toEqual([
      { content: "", status: "pending" },
      { content: "ok", status: "done" },
    ]);
  });

  it("returns nothing for a non-array value", () => {
    expect(normalizeTodos(undefined)).toEqual([]);
    expect(normalizeTodos({ content: "x" })).toEqual([]);
  });
});
