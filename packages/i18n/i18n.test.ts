// i18n infrastructure tests: key parity between locales, locale normalization,
// and token interpolation. English is the shape of truth; every other locale must
// mirror its key set exactly (§17 localization checkpoint).
import { describe, expect, it } from "vitest";
import { en } from "./en";
import { zh } from "./zh";
import { dictionaries, DEFAULT_LOCALE, normalizeLocale } from "./dictionaries";
import { interpolate } from "./I18nContext";

describe("i18n dictionary integrity", () => {
  it("zh mirrors every en key (no missing, no extras)", () => {
    const enKeys = Object.keys(en) as string[];
    const zhKeys = Object.keys(zh);
    expect(zhKeys.filter((k) => !enKeys.includes(k))).toEqual([]);
    expect(enKeys.filter((k) => !zhKeys.includes(k))).toEqual([]);
  });

  // Strings are rendered as plain text, so an HTML entity such as "&rsquo;" or "&amp;"
  // would show up literally. Write the character itself.
  it("no string contains an HTML entity", () => {
    const entity = /&(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);/;
    for (const [name, dict] of Object.entries({ en, zh })) {
      const bad = Object.entries(dict as Record<string, string>).filter(([, value]) => entity.test(value));
      expect(bad, `${name} strings with HTML entities`).toEqual([]);
    }
  });

  it("every registered locale is non-empty and keyed identically to en", () => {
    const enKeys = Object.keys(en).sort();
    for (const locale of Object.keys(dictionaries) as (keyof typeof dictionaries)[]) {
      const dict = dictionaries[locale];
      expect(dict).toBeTruthy();
      expect(Object.keys(dict).sort()).toEqual(enKeys);
    }
  });

  it("every zh value is non-empty (no accidental blank strings)", () => {
    for (const [key, value] of Object.entries(zh)) {
      expect(value.trim(), key).not.toBe("");
    }
  });

  // Untranslated entries were once left as runs of "?" (e.g. "??????"), which the
  // non-empty check above happily accepted. Two question marks in a row are never
  // intentional punctuation, so treat them as a missing translation in any locale.
  it("no value contains a question-mark placeholder", () => {
    for (const [name, dict] of Object.entries({ en, zh })) {
      for (const [key, value] of Object.entries(dict as Record<string, string>)) {
        expect(/\?{2,}/.test(value), `${name}:${key}`).toBe(false);
      }
    }
  });

  // A translation that renames or invents a {token} renders the raw placeholder,
  // so every zh token must exist in en. Omissions are allowed: Chinese does not
  // need English plural suffixes such as {s} in "{n} run{s}".
  it("uses only interpolation tokens that en defines", () => {
    const tokens = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      const known = new Set(tokens(en[key]));
      expect(tokens(zh[key]).filter((token) => !known.has(token)), key).toEqual([]);
    }
  });
});

describe("normalizeLocale", () => {
  it("maps exact and shorthand values to a supported Locale", () => {
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("en-US")).toBe("en-US");
    expect(normalizeLocale("en")).toBe("en-US");
  });

  it("falls back to the default for unknown, null, or undefined input", () => {
    expect(normalizeLocale("fr-FR")).toBe(DEFAULT_LOCALE);
    expect(normalizeLocale("")).toBe(DEFAULT_LOCALE);
    expect(normalizeLocale(null)).toBe(DEFAULT_LOCALE);
    expect(normalizeLocale(undefined)).toBe(DEFAULT_LOCALE);
  });
});

describe("interpolation", () => {
  it("replaces {tokens} with provided values", () => {
    expect(interpolate("Hello {name}", { name: "Delta" })).toBe("Hello Delta");
  });

  it("leaves unknown tokens untouched", () => {
    expect(interpolate("A {missing} token", { name: "x" })).toBe("A {missing} token");
  });

  it("returns template unchanged when no vars are given", () => {
    expect(interpolate("static")).toBe("static");
  });
});
