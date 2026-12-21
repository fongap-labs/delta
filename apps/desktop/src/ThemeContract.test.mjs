import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The Vitest CSS stub is not the authored stylesheet; inspect source files directly.
// Resolved from the app root: under vmThreads import.meta.url is not a file URL.
const source = resolve(process.cwd(), "src");
// Normalized to LF so selector matching does not depend on the checkout's line endings.
const theme = readFileSync(resolve(source, "styles.css"), "utf8").replace(/\r\n/g, "\n");
const controls = readFileSync(resolve(source, "ui.css"), "utf8").replace(/\r\n/g, "\n");
const themeModule = readFileSync(resolve(source, "theme.ts"), "utf8");
const themeInit = readFileSync(resolve(process.cwd(), "public", "theme-init.js"), "utf8");

// Source-level theme contracts, not a substitute for screenshot or contrast audits.
function rule(source, selector) {
  const start = source.indexOf(selector + " {");
  if (start < 0) throw new Error("Missing CSS rule: " + selector);
  const open = source.indexOf("{", start);
  const close = source.indexOf("}", open + 1);
  if (close < 0) throw new Error("Unclosed CSS rule: " + selector);
  return source.slice(open + 1, close);
}

function token(block, name) {
  const match = block.match(new RegExp("--" + name + "\\s*:\\s*([^;]+)"));
  if (!match) throw new Error("Missing theme token: " + name);
  return match[1].trim();
}

describe("desktop visual theme contract", () => {
  it("keeps the established light and dark primary accent colors", () => {
    const light = rule(theme, ":root");
    const dark = rule(theme, 'html[data-theme="dark"]');
    expect(token(light, "teal-600")).toBe("#286f78");
    expect(token(light, "brand")).toBe("#286f78");
    expect(token(light, "primary")).toBe("var(--teal-600)");
    expect(token(dark, "primary")).toBe("#60b4bf");
    expect(token(light, "on-primary")).toBe("#ffffff");
    expect(token(dark, "on-primary")).toBe("#0e1a1c");
  });

  it("keeps shared marks and canvases on named tokens", () => {
    const light = rule(theme, ":root");
    const dark = rule(theme, 'html[data-theme="dark"]');
    for (const name of [
      "on-ok",
      "on-brand",
      "artifact-canvas",
      "switch-knob",
      "delta-green",
      "pdf-page-shadow",
      "connector-neutral",
      "connector-neutral-soft",
    ]) {
      expect(token(light, name)).toBeTruthy();
    }
    expect(token(dark, "badge-plate")).toBe("#eef0f3");
    // A literal fallback hides a colour outside the theme; tokens are the only source.
    expect(theme).not.toMatch(/var\(--[\w-]+,\s*(?:#[0-9a-f]{3,8}|rgba?\()/i);
  });

  it("keeps interactive colors semantic and owned by the main theme", () => {
    expect(controls.match(/#[0-9a-f]{3,8}\b/gi)).toBeNull();
    expect(rule(controls, ".ds-button-primary")).toContain("var(--primary)");
    expect(rule(controls, ".ds-button-primary")).toContain("var(--on-primary)");
    expect(rule(controls, ".ds-button-primary:hover:not(:disabled)")).toContain("var(--primary-hover)");
    expect(rule(controls, ".ds-button-primary:active:not(:disabled)")).toContain("var(--primary-pressed)");
    expect(rule(controls, ".ds-button-danger")).toContain("var(--danger)");
  });

  it("preserves visible focus for keyboard actions and editable fields", () => {
    const buttonFocus = rule(controls, ".ds-button:focus-visible");
    expect(buttonFocus).toContain("2px solid var(--focus-ring)");
    expect(buttonFocus).toContain("outline-offset: 2px");
    // Text fields share one inner-stroke contract; the teal is --focus-ring.
    const fieldFocus = rule(controls, ".ds-focus-surface:focus-within");
    expect(fieldFocus).toContain("var(--ui-field-focus-color)");
    expect(fieldFocus).toContain("var(--ui-field-focus-inset)");
    expect(controls).toContain("--ui-field-focus-color: var(--focus-ring)");
    expect(rule(controls, ".ds-icon-button:focus-visible,\n.ds-disclosure-trigger:focus-visible"))
      .toContain("var(--focus-ring)");
  });

  // theme-init.js runs before any module loads, so it cannot import theme.ts; both are
  // hand-maintained and must at least agree on the storage key and the auto semantics.
  it("keeps the pre-paint theme script in sync with the theme module", () => {
    for (const sourceText of [themeInit, themeModule]) {
      expect(sourceText).toContain("delta-theme");
    }
    expect(themeInit).toContain('t === "dark"');
    expect(themeInit).toContain('t !== "light"');
  });

  it("retains reduced-motion support for shared interactive surfaces", () => {
    expect(controls).toContain("@media (prefers-reduced-motion: reduce)");
    expect(controls).toContain(".ds-button, .ds-field, .ds-nav-button");
    expect(controls).toContain("transition: none");
  });
});
