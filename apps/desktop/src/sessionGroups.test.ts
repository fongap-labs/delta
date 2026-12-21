import { describe, expect, it } from "vitest";
import { dateBucket, groupByDate } from "./sessionGroups";

// A fixed "now": Wednesday 2026-10-14 15:00 local.
const NOW = new Date(2026, 9, 14, 15, 0, 0).getTime();

describe("dateBucket", () => {
  it("buckets by local calendar day, not by 24h windows", () => {
    expect(dateBucket("2026-10-14 00:05:00", NOW)).toBe("today");
    expect(dateBucket("2026-10-13 23:59:00", NOW)).toBe("yesterday");
    expect(dateBucket("2026-10-08 12:00:00", NOW)).toBe("last7");
    expect(dateBucket("2026-10-07 12:00:00", NOW)).toBe("last7");
    expect(dateBucket("2026-10-06 23:59:00", NOW)).toBe("earlier");
  });
  it("accepts ISO stamps and treats missing / invalid ones as earlier", () => {
    expect(dateBucket("2026-10-14T09:00:00", NOW)).toBe("today");
    expect(dateBucket(null, NOW)).toBe("earlier");
    expect(dateBucket("not a date", NOW)).toBe("earlier");
  });
});

describe("groupByDate", () => {
  it("keeps the incoming order inside a bucket and drops empty buckets", () => {
    const items = [
      { id: "a", updated_at: "2026-10-14 10:00:00" },
      { id: "b", updated_at: "2026-10-14 09:00:00" },
      { id: "c", updated_at: "2026-09-01 09:00:00" },
    ];
    const groups = groupByDate(items, NOW);
    expect(groups.map((g) => g.bucket)).toEqual(["today", "earlier"]);
    expect(groups[0].items.map((i) => i.id)).toEqual(["a", "b"]);
  });
});

