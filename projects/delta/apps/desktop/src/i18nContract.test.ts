import { describe, expect, it } from "vitest";
import { en } from "@delta/i18n/en";
import { zh } from "@delta/i18n/zh";

// The UI ships in English and Simplified Chinese only, so both dictionaries are
// authoritative: a key in one and not the other is a bug, and a literal key the
// code asks for must exist in both (otherwise the raw key reaches the screen).
const sources = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.*"], {
  query: "?raw",
  eager: true,
  import: "default",
}) as Record<string, string>;
const enKeys = new Set(Object.keys(en));
const zhKeys = new Set(Object.keys(zh));

// Prefixes assembled at runtime (`connectors.${name}`, `providers.${id}`): the
// full key cannot be known statically, so only these roots are exempt.
const DYNAMIC_PREFIXES = ["connectors.", "connectors.field.", "providers.", "providers.protocols."];

describe("i18n contract", () => {
  it("keeps the English and Chinese dictionaries in parity", () => {
    expect([...enKeys].filter((key) => !zhKeys.has(key)).sort()).toEqual([]);
    expect([...zhKeys].filter((key) => !enKeys.has(key)).sort()).toEqual([]);
  });

  it("defines every literal key the UI asks for", () => {
    const missing: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      for (const match of text.matchAll(/(?:^|[^\w])t\(\s*"([\w.]+)"/g)) {
        const key = match[1];
        if (DYNAMIC_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
        if (enKeys.has(key) && zhKeys.has(key)) continue;
        missing.push(`${key} (${file})`);
      }
    }
    expect([...new Set(missing)].sort()).toEqual([]);
  });
});
