import { describe, expect, it } from "vitest";
import { localizeNoticeText } from "./notices";

const t = (key: string, vars?: Record<string, string | number>, fallback?: string) =>
  key === "transcript.memoryInjected" ? `Memory: ${vars?.n}` : fallback ?? key;

describe("localizeNoticeText", () => {
  it("localizes the memory marker with the count only", () => {
    // The marker carries ids, never memory text; the localized line drops even the ids.
    expect(localizeNoticeText("Memory injected: 2 (ids 4, 5)", t)).toBe("Memory: 2");
    expect(localizeNoticeText("Memory injected: 1 (ids 9)", t)).toBe("Memory: 1");
  });

  it("passes unknown notices through verbatim", () => {
    expect(localizeNoticeText("Something the runtime said", t)).toBe(
      "Something the runtime said",
    );
  });
});
